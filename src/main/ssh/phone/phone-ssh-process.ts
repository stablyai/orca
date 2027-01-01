import { spawnProcess } from '@orca/process-host'
import { once } from 'node:events'
import { access, constants, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import type {
  PhoneSshIdentity,
  PhoneSshOutput,
  PhoneSshProof
} from '#shared/rpc-contract/ssh/phone-ssh'
import { phoneSshAgent, servePhoneAgent } from './phone-ssh-agent'

// Node exposes neither Linux parent-death signals nor SO_PEERCRED on Unix sockets.
// Fixed isolated helpers, no shell or user Python paths. exec preserves the PID we check.
const EXEC_SSH = String.raw`
import ctypes, os, signal, sys
if ctypes.CDLL(None).prctl(1, signal.SIGKILL, 0, 0, 0) != 0 or os.getppid() != int(sys.argv[1]):
    sys.exit(1)
os.execv('/usr/bin/ssh', ['ssh'] + sys.argv[2:])
`
const CHECK_PEER = String.raw`
import socket, struct, sys
cred = socket.socket(fileno=0).getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
sys.exit(0 if struct.unpack('iII', cred)[0] == int(sys.argv[1]) else 1)
`
const ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' }
const MAX_OUTPUT_BYTES = 256 * 1024

// Only fixed diagnostics can cross the CLI boundary. Never relay raw subprocess exceptions.
export class PhoneSshProcessError extends Error {}

async function requireExecutable(path: '/usr/bin/python3' | '/usr/bin/ssh'): Promise<void> {
  try {
    await access(path, constants.X_OK)
  } catch {
    throw new PhoneSshProcessError(`Phone SSH requires an executable at ${path}.`)
  }
}

async function checkPeer(socket: Socket, pid: number): Promise<void> {
  const check = spawnProcess({
    program: '/usr/bin/python3',
    args: ['-I', '-S', '-c', CHECK_PEER, String(pid)],
    stdio: [socket, 'ignore', 'ignore'],
    env: ENV
  })
  const timer = setTimeout(() => check.kill('SIGKILL'), 3000)
  try {
    const [code] = await once(check, 'close')
    if (code !== 0) {
      throw new Error('Unverified SSH client.')
    }
  } finally {
    clearTimeout(timer)
  }
}

function launch(identity: PhoneSshIdentity, directory: string) {
  const [user, target] = identity.destination.split('@')
  const [host, port = '22'] = target!.split(':')
  return spawnProcess({
    program: '/usr/bin/python3',
    args: [
      '-I',
      '-S',
      '-c',
      EXEC_SSH,
      String(process.pid),
      '-F',
      'none',
      '-T',
      '-a',
      '-x',
      '-S',
      'none',
      '-o',
      'BatchMode=yes',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'PreferredAuthentications=publickey',
      '-o',
      'PubkeyAcceptedAlgorithms=ecdsa-sha2-nistp256',
      '-o',
      'IdentityFile=none',
      '-o',
      'AddKeysToAgent=no',
      '-o',
      'HostKeyAlgorithms=ssh-ed25519',
      '-o',
      'HostKeyAlias=orca-phone',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'UpdateHostKeys=no',
      '-o',
      'GlobalKnownHostsFile=none',
      '-o',
      `UserKnownHostsFile=${join(directory, 'known_hosts')}`,
      '-o',
      `IdentityAgent=${join(directory, 'agent')}`,
      '-o',
      'ConnectTimeout=12',
      '-l',
      user!,
      '-p',
      port,
      '--',
      host!,
      'sh',
      '-s'
    ],
    env: ENV,
    cwd: directory
  })
}

function capture(child: ReturnType<typeof launch>, cancel: () => void) {
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  let total = 0
  function collect(chunks: Buffer[], chunk: Buffer): void {
    total += chunk.length
    if (total > MAX_OUTPUT_BYTES) {
      cancel()
      return
    }
    chunks.push(chunk)
  }
  child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk))
  child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk))
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', cancel)
  }
  return (exitCode: number | null): PhoneSshOutput => {
    if (total > MAX_OUTPUT_BYTES) {
      throw new PhoneSshProcessError(
        'Phone SSH exceeded 256 KiB of output. The script may have run. Check before retrying.'
      )
    }
    if (exitCode === null) {
      throw new PhoneSshProcessError(
        'Phone SSH failed or was cancelled after approval. The script may have run. Check before retrying.'
      )
    }
    return {
      stdoutBase64: Buffer.concat(stdout).toString('base64'),
      stderrBase64: Buffer.concat(stderr).toString('base64'),
      exitCode
    }
  }
}

export async function runPhoneSsh(
  identity: PhoneSshIdentity,
  command: string,
  signal: AbortSignal,
  approve: (proof: PhoneSshProof) => Promise<string>
): Promise<PhoneSshOutput> {
  if (process.platform !== 'linux') {
    throw new Error('Phone SSH requires Linux.')
  }
  const agent = phoneSshAgent(identity, approve)
  await requireExecutable('/usr/bin/python3')
  await requireExecutable('/usr/bin/ssh')
  // Fixed short path keeps ssh_config expansion and Unix path truncation out of the trust boundary.
  const directory = await mkdtemp('/tmp/orca-phone-')
  const server = createServer({ pauseOnConnect: true })
  let peer: Socket | undefined
  let child: ReturnType<typeof launch> | undefined
  let failed = false
  let signed = false
  function cancel(): void {
    failed = true
    peer?.destroy()
    child?.kill('SIGKILL')
  }
  try {
    await writeFile(
      join(directory, 'known_hosts'),
      `orca-phone ssh-ed25519 ${identity.hostKey}\n`,
      { flag: 'wx', mode: 0o600 }
    )
    server.listen(join(directory, 'agent'))
    await once(server, 'listening')
    server.on('error', cancel)
    server.on('connection', (socket) => {
      const ssh = child
      if (peer || !ssh?.pid || failed) {
        socket.destroy()
        cancel()
        return
      }
      peer = socket
      server.close()
      socket.on('error', cancel)
      socket.on('close', () => {
        if (!signed) {
          cancel()
        }
      })
      void checkPeer(socket, ssh.pid)
        .then(async () => {
          await servePhoneAgent(socket, agent)
          signal.throwIfAborted()
          signed = true
          // Never send the script to a server that accepted "none" authentication.
          ssh.stdin.end(`${command}\n`)
        })
        .catch(cancel)
    })
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    child = launch(identity, directory)
    const result = capture(child, cancel)
    const [exitCode] = await once(child, 'close')
    if (!signed) {
      throw new PhoneSshProcessError(
        'Phone SSH failed or was cancelled before the script was sent.'
      )
    }
    return result(!failed && typeof exitCode === 'number' ? exitCode : null)
  } finally {
    signal.removeEventListener('abort', cancel)
    peer?.destroy()
    if (server.listening) {
      server.close()
    }
    await rm(directory, { recursive: true, force: true })
  }
}
