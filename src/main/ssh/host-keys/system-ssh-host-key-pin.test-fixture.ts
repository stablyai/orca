import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerConnectionListener } from 'ssh2'
import { initSshHostKeyStoreFile, trustHostKey } from './ssh-host-key-store'
import { loadSsh2 } from '../authentication/ssh2-module-load'
import { createOpenSshPrivateKeyFixture } from '../authentication/testing/ssh-security-key-identity.test-fixture'
import { writeSshTestClient } from '../system-transport/testing/ssh-client.test-fixture'

export type TestKey = 'server-key' | 'other-key'

/** Loopback-only SSH server with generated keys and no real command execution. */
export async function startPinTestServer(
  dir: string,
  options: PinTestOptions,
  cleanups: (() => void)[]
) {
  const ssh2 = loadSsh2()
  const keys = {
    'server-key': ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }),
    'other-key': ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 })
  }
  const publicKey = (key: TestKey): string => keys[key].public.split(' ')[1]!
  writeFileSync(
    join(dir, 'client-key'),
    ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).private,
    {
      mode: 0o600
    }
  )
  const postQuantumKey = join(dir, 'pq-key')
  writeFileSync(postQuantumKey, createOpenSshPrivateKeyFixture(['ssh-mldsa44-ed25519']), {
    mode: 0o600
  })

  const fidoKey = join(dir, 'fallback-key')
  if (options.fidoFallback) {
    writeFileSync(fidoKey, createOpenSshPrivateKeyFixture(['sk-ssh-ed25519@openssh.com']), {
      mode: 0o600
    })
  }
  const observed = { forwarded: false, logins: 0 }
  const onConnection: ServerConnectionListener = (client) => {
    client.on('error', () => {})
    client.on('authentication', (ctx) => {
      if (options.cancelPassword) {
        ctx.reject(['password'])
      } else if (ctx.method === 'publickey' && !options.rejectLogin) {
        ctx.accept()
      } else {
        ctx.reject(['publickey'])
      }
    })
    client.on('ready', () => observed.logins++)
    client.on('session', (accept) => {
      const session = accept()
      session.on('auth-agent', (allow) => {
        observed.forwarded = true
        allow?.()
      })
      session.on('exec', (acceptExec, _reject, info) => {
        const stream = acceptExec()
        if (info.command.includes('hold-channel')) {
          stream.once('data', (message: Buffer) => {
            stream.write(message)
            stream.exit(0)
            stream.end()
          })
          stream.write('ready')
          return
        }
        stream.write('ORCA-SYSTEM-SSH-OK\n')
        stream.exit(0)
        stream.end()
      })
    })
  }
  let server = new ssh2.Server({ hostKeys: [keys['server-key'].private] }, onConnection)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanups.push(() => server.close())
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP address')
  }
  const { port } = address

  const rotate = async (): Promise<void> => {
    const closed = once(server, 'close')
    server.close()
    await closed
    server = new ssh2.Server(
      { hostKeys: [ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] },
      onConnection
    )
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
  }
  return { port, publicKey, postQuantumKey, fidoKey, observed, rotate }
}

export async function seedPinTestStore(
  dir: string,
  options: PinTestOptions,
  trusted: TestKey | null,
  { port, publicKey }: Awaited<ReturnType<typeof startPinTestServer>>,
  cleanups: (() => void)[]
): Promise<void> {
  initSshHostKeyStoreFile(join(dir, 'orca-data.json'))
  if (options.readOnlyStore) {
    const profile = join(dir, 'read-only')
    mkdirSync(profile)
    cleanups.push(() => chmodSync(profile, 0o700))
    initSshHostKeyStoreFile(join(profile, 'data.json'))
  }
  if (options.inaccessibleStore) {
    writeFileSync(join(dir, 'ssh-host-keys.json'), '{"version":999,"hostKeys":[]}')
  }
  if (trusted) {
    await trustHostKey({
      host: options.pickerAlias ? 'my-alias' : '127.0.0.1',
      port: options.initial === 'pinned-port' ? 1 : port,
      keyType: 'ecdsa-sha2-nistp256',
      key: Buffer.from(publicKey(trusted), 'base64')
    })
  }
  if (options.updateTrust === 'partial') {
    const second = loadSsh2().utils.generateKeyPairSync('ecdsa', { bits: 384 }).public
    await trustHostKey({
      host: '127.0.0.1',
      port,
      keyType: 'ecdsa-sha2-nistp384',
      key: Buffer.from(second.split(' ')[1]!, 'base64')
    })
  }
  if (options.readOnlyStore) {
    chmodSync(join(dir, 'read-only'), 0o500)
  }
}

export type PinTestOptions = {
  known?: TestKey | 'different-type'
  selectedAuthority?: boolean
  changeBeforeHandshake?: boolean
  unsupportedCapture?: boolean
  bare?: boolean
  configuredForward?: boolean
  configuredSystem?: boolean
  userMaster?: 'configured' | 'unresolved'
  revoked?: 'configured' | 'default'
  confirm?: (prompt: string) => string | null
  initial?:
    | 'different-port'
    | 'pinned-port'
    | 'different-files'
    | 'no-globals'
    | 'ask-original'
    | 'user-revoked'
    | 'conflict'
    | 'same-key'
    | 'empty-user'
    | 'bare-server'
    | 'bare-other'
  pickerAlias?: boolean
  inaccessibleStore?: boolean
  disabledUserFile?: 'none' | '/dev/null /dev/null' | 'disabled-first'
  ephemeral?: boolean
  selectedProbe?: 'transient' | 'unavailable'
  fingerprintMd5?: boolean
  fidoFallback?: boolean
  readOnlyStore?: boolean
  rejectLogin?: boolean
  jumpApproval?: boolean
  updateTrust?:
    | 'alias'
    | 'alias-master'
    | 'command'
    | 'transfer'
    | 'forward'
    | 'master'
    | 'alternate'
    | 'partial'
    | 'stored'
    | 'rotate'
  forwardAgent?: 'socket' | 'yes'
  strict?: 'ask' | 'yes' | 'no' | 'accept-new'
  command?: 'empty' | 'trusted' | 'revoked'
  selectedOnlyCommand?: boolean
  sessionWriteFailure?: boolean
  cancelPassword?: boolean
}

function writePinTestTrustFiles(
  dir: string,
  host: string,
  keyLine: (key: TestKey, name?: string) => string,
  options: PinTestOptions
) {
  const knownHosts = join(dir, 'known_hosts')
  if (options.known === 'different-type') {
    writeFileSync(
      knownHosts,
      `${host} ${loadSsh2().utils.generateKeyPairSync('ecdsa', { bits: 384 }).public}\n`
    )
  } else if (options.known) {
    const line = keyLine(options.known, options.bare ? '127.0.0.1' : host)
    writeFileSync(knownHosts, options.selectedAuthority ? `@cert-authority ${line}` : line)
  } else if (options.disabledUserFile === 'disabled-first') {
    writeFileSync(knownHosts, '')
  }
  const globalFile = join(dir, 'global keys')
  const commandFile = join(dir, 'command-keys')
  if (options.command) {
    const marker = options.command === 'revoked' ? '@revoked ' : ''
    writeFileSync(commandFile, options.command === 'empty' ? '' : marker + keyLine('server-key'))
  }
  writeFileSync(globalFile, options.revoked ? `@revoked ${keyLine('server-key')}` : '')
  if (options.jumpApproval) {
    // Only the jump needs confirmation. The target is already verified via bare-host fallback.
    writeFileSync(globalFile, keyLine('server-key', '127.0.0.1'))
  }
  return { knownHosts, globalFile, commandFile }
}

export function startUserMaster(
  dir: string,
  config: string,
  realSsh: string,
  trusted: string,
  cleanups: (() => void)[]
): void {
  const otherTrust = join(dir, 'master')
  writeFileSync(otherTrust, trusted)
  const master = spawn(
    realSsh,
    [
      '-F',
      config,
      '-M',
      '-N',
      '-o',
      'ControlPersist=no',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      `UserKnownHostsFile="${otherTrust}"`,
      'pinned'
    ],
    { stdio: 'ignore' }
  )
  cleanups.push(() => void master.kill())
}

export function writePinTestClient(
  dir: string,
  realSsh: string,
  runtime: string,
  server: Awaited<ReturnType<typeof startPinTestServer>>,
  options: PinTestOptions
) {
  const { port, postQuantumKey, fidoKey, publicKey } = server
  const host = `[127.0.0.1]:${port}`
  const socket = join(runtime, 'user')
  const agentSocket = join(runtime, 'agent')
  const keyLine = (key: TestKey, name = host): string =>
    `${name} ecdsa-sha2-nistp256 ${publicKey(key)}\n`
  const { knownHosts, globalFile, commandFile } = writePinTestTrustFiles(
    dir,
    host,
    keyLine,
    options
  )
  const config = join(dir, 'ssh_config')
  const userFiles =
    options.disabledUserFile === 'disabled-first'
      ? `/dev/null "${knownHosts}"`
      : (options.disabledUserFile ?? `"${knownHosts}"`)
  writeFileSync(
    config,
    `Host pinned
  HostName 127.0.0.1
  Port ${port}
  User alice
  IdentityFile "${postQuantumKey}"
  ${options.fidoFallback ? `IdentityFile "${fidoKey}"` : ''}
  IdentityFile "${join(dir, 'client-key')}"
  IdentitiesOnly yes
  IdentityAgent ${options.forwardAgent ? agentSocket : 'none'}
  ForwardAgent ${options.forwardAgent === 'socket' ? agentSocket : (options.forwardAgent ?? 'no')}
  StrictHostKeyChecking ${options.strict ?? (options.confirm ? 'ask' : 'no')}
  ${options.command ? `KnownHostsCommand /bin/cat "${commandFile}"` : ''}
  FingerprintHash ${options.fingerprintMd5 ? 'md5' : 'sha256'}
  UserKnownHostsFile ${userFiles}
  HashKnownHosts yes
  ${options.configuredForward ? `LocalForward 127.0.0.1:${port} 127.0.0.1:22\n  ExitOnForwardFailure yes` : ''}
  GlobalKnownHostsFile "${globalFile}"
${options.userMaster ? `  ControlMaster auto\n  ControlPath ${socket}\n  ControlPersist 60` : ''}
`
  )
  const wrapper = writeClientWrapper(dir, realSsh, config, knownHosts, keyLine, options)
  return { host, keyLine, socket, agentSocket, config, knownHosts, wrapper }
}

/** One isolated wrapper can give the two client probes different effective trust. */
function writeClientWrapper(
  dir: string,
  realSsh: string,
  config: string,
  knownHosts: string,
  keyLine: (key: TestKey, name?: string) => string,
  options: PinTestOptions
): string {
  const wrapper = join(dir, 'ssh-wrapper.sh')
  const race = options.changeBeforeHandshake
    ? `case "$*" in
  *ORCA-SYSTEM-SSH-OK*) printf '%s' '${keyLine('server-key')}' > "${knownHosts}" ;;
esac\n`
    : ''
  const legacy = options.unsupportedCapture
    ? `case "$*" in
  *KnownHostsCommand=*)
    if [ "$query" != yes ]; then : > "${dir}/unsupported"; fi
    echo "Bad configuration option: KnownHostsCommand" >&2
    exit 255 ;;
esac\n`
    : ''
  if (options.pickerAlias) {
    mkdirSync(join(dir, '.ssh'))
    writeFileSync(
      join(dir, '.ssh', 'config'),
      `Host pinned\n  HostKeyAlias my-alias\n  Include "${config}"\n`
    )
  }
  // Simulate a client whose host-specific -G fails but whose compiled defaults include our revocation.
  const noConfig =
    options.revoked === 'default' ||
    options.userMaster === 'unresolved' ||
    options.initial === 'ask-original' ||
    options.initial === 'user-revoked'
      ? `case "$*" in
  "-F none -G "*) exec "${realSsh}" -F "${config}" -G pinned ;;
  *) if [ "$query" = yes ]; then exit 1; fi ;;
esac\n`
      : ''
  const transient = options.selectedProbe
    ? `if [ ! -e "${dir}/first" ]; then
  : > "${dir}/first"
elif [ ! -e "${dir}/failed" ] || [ "${options.selectedProbe}" = unavailable ]; then
  case "$*" in
    "-F none -G "*) exec "${realSsh}" -F "${config}" -G pinned ;;
    *) if [ "$query" = yes ]; then : > "${dir}/failed"; exit 1; fi ;;
  esac
fi\n`
    : ''
  const otherFile = join(dir, 'original')
  let initialOptions = '-p 1'
  if (options.initial === 'different-files' || options.initial === 'user-revoked') {
    writeFileSync(otherFile, `@revoked ${keyLine('server-key')}`)
    const list = options.initial === 'different-files' ? 'Global' : 'User'
    initialOptions = `-o '${list}KnownHostsFile="${otherFile}"'`
  } else if (options.initial === 'no-globals') {
    initialOptions = '-o GlobalKnownHostsFile=none'
  } else if (options.initial === 'ask-original') {
    initialOptions = '-o StrictHostKeyChecking=ask'
  } else if (options.initial === 'empty-user') {
    initialOptions = '-o UserKnownHostsFile=none'
  } else if (options.initial === 'bare-server' || options.initial === 'bare-other') {
    writeFileSync(
      otherFile,
      keyLine(options.initial === 'bare-server' ? 'server-key' : 'other-key', '127.0.0.1')
    )
    initialOptions = `-o 'UserKnownHostsFile="${otherFile}"'`
  } else if (options.initial === 'conflict' || options.initial === 'same-key') {
    writeFileSync(otherFile, keyLine(options.initial === 'conflict' ? 'other-key' : 'server-key'))
    initialOptions = `-o 'UserKnownHostsFile="${otherFile}"'`
  }
  const original = options.initial
    ? `if [ ! -e "${dir}/resolved" ]; then
  : > "${dir}/resolved"
  exec "${realSsh}" -F "${config}" ${options.selectedOnlyCommand ? '-o KnownHostsCommand=none' : ''} ${initialOptions} "$@"
fi\n`
    : ''
  const jump = options.jumpApproval
    ? `if [ -n "$SSH_ASKPASS" ] && [ ! -e "${dir}/jump" ]; then
  : > "${dir}/jump"
  "$SSH_ASKPASS" "The authenticity of host 'jump (127.0.0.2)' can't be established.
ECDSA key fingerprint is SHA256:${'A'.repeat(43)}.
Are you sure you want to continue connecting (yes/no/[fingerprint])?" >/dev/null || exit 1
fi\n`
    : ''
  writeSshTestClient(
    wrapper,
    `query=no
for arg in "$@"; do if [ "$arg" = -G ]; then query=yes; break; fi; done
${legacy}${original}${noConfig}${transient}${jump}${race}if [ "$1" = "-F" ]; then exec "${realSsh}" "$@"; fi
exec "${realSsh}" -F "${config}" "$@"\n`
  )
  return wrapper
}
