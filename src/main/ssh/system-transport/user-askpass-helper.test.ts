import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { createSshConnectionCallbacks } from '../../ipc/ssh/ssh-connection-state-callbacks'
import { requestCredential, submitCredential } from '../../ipc/ssh/ssh-passphrase'
import { setSshDesktopHost, sshDesktopHost } from '../application/ssh-desktop-host'
import {
  clearSshCredentialDeclined,
  isSshCredentialDeclined
} from '../authentication/ssh-credential-decline'
import { explainedSshConnectError } from '../connection/explained-ssh-connect-error'
import type { SshConnection } from '../connection/ssh-connection'
import { describeRejectedSshConnect } from '../connection/ssh-connect-failure-next-step'
import { SshConnectionManager } from '../connection/ssh-connection-manager'
import { createSystemSshAskpassBridge, type SystemSshAskpassBridge } from './system-ssh-askpass'
import { runUserAskpass, type UserAskpassRequest } from './user-askpass-helper'

const TARGET = 'user-askpass-host'
const HOST_KEY_PROMPT = 'Are you sure you want to continue connecting (yes/no/[fingerprint])?'
let dir: string
let bridge: SystemSshAskpassBridge | null = null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca user askpass-'))
})

afterEach(async () => {
  await bridge?.dispose()
  bridge = null
  vi.unstubAllEnvs()
  clearSshCredentialDeclined(TARGET)
  rmSync(dir, { recursive: true, force: true })
})

function writeHelper(body: string, firstLine = '#!/bin/sh'): string {
  const helperPath = join(dir, 'helper.sh')
  writeFileSync(helperPath, `${firstLine}\n${body}\n`, { mode: 0o700 })
  return helperPath
}

function writeLoggingHelper(ending: string): { helperPath: string; prompts: () => string } {
  const log = join(dir, 'prompts')
  return {
    helperPath: writeHelper(`printf '%s\\n' "$1" >> "${log}"\n${ending}`),
    prompts: () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  }
}

function askAsSsh(
  { env }: SystemSshAskpassBridge,
  prompt: string
): Promise<{ failed: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(
      env.SSH_ASKPASS ?? '',
      [prompt],
      { env: { ...process.env, ...env } },
      (error, stdout) => resolve({ failed: error !== null, stdout })
    )
  })
}

async function openBridge(
  answer: (userAskpass: UserAskpassRequest | undefined) => Promise<string | null | undefined>
): Promise<SystemSshAskpassBridge> {
  const opened = await createSystemSshAskpassBridge({
    fallbackHostDetail: 'host.example',
    requestCredential: (_kind, _detail, _echo, _abandoned, userAskpass) => answer(userAskpass)
  })
  if (!opened) {
    throw new Error('Expected an askpass bridge')
  }
  bridge = opened
  return opened
}

describe.skipIf(process.platform === 'win32')("the user's own SSH_ASKPASS helper", () => {
  it.each([
    { require: 'force', display: '', answeredBy: 'helper' },
    { require: 'Prefer', display: ':0', answeredBy: 'helper' },
    { require: 'prefer', display: '', answeredBy: 'orca' },
    { require: '', display: ':0', answeredBy: 'orca' },
    { require: 'never', display: ':0', answeredBy: 'orca' }
  ])(
    'with REQUIRE="$require" and DISPLAY="$display", $answeredBy answers credentials but never host keys',
    async ({ require, display, answeredBy }) => {
      const { helperPath, prompts } = writeLoggingHelper('printf "helper\\nsecond line\\n"')
      vi.stubEnv('SSH_ASKPASS', helperPath)
      vi.stubEnv('SSH_ASKPASS_REQUIRE', require)
      vi.stubEnv('DISPLAY', display)
      vi.stubEnv('WAYLAND_DISPLAY', '')
      const opened = await openBridge(async (userAskpass) =>
        userAskpass
          ? requestCredential(TARGET, 'password', 'host', false, undefined, undefined, userAskpass)
          : 'orca'
      )

      expect(await askAsSsh(opened, HOST_KEY_PROMPT)).toEqual({ failed: true, stdout: '' })
      expect(prompts()).toBe('')

      const prompt = 'Verify "$(echo pwned)" `id` password: '
      expect(await askAsSsh(opened, prompt)).toEqual({ failed: false, stdout: `${answeredBy}\n` })
      expect(prompts()).toBe(answeredBy === 'helper' ? `${prompt}\n` : '')
    }
  )

  it('runs a helper script that has no #! line, as OpenSSH does', async () => {
    const helperPath = writeHelper('printf "%s" "$1"', '# no interpreter line')
    const prompt = `it's "$(echo pwned)" \`id\` password: `
    const { signal } = new AbortController()

    expect(await runUserAskpass({ helperPath, prompt }, signal)).toBe(prompt)
    expect(await runUserAskpass({ helperPath: join(dir, 'missing'), prompt }, signal)).toBeNull()
  })

  it('leaves only the prompt it cannot answer to the dialog', async () => {
    const { helperPath, prompts } = writeLoggingHelper(
      'case "$1" in *second*) echo helper ;; *third*) echo ;; *) exit 1 ;; esac'
    )
    vi.stubEnv('SSH_ASKPASS', helperPath)
    vi.stubEnv('SSH_ASKPASS_REQUIRE', 'force')
    const opened = await openBridge(async (userAskpass) =>
      userAskpass
        ? requestCredential(TARGET, 'password', 'host', false, undefined, undefined, userAskpass)
        : 'orca'
    )

    expect((await askAsSsh(opened, 'first password:')).stdout).toBe('orca\n')
    expect((await askAsSsh(opened, 'second password:')).stdout).toBe('helper\n')
    expect((await askAsSsh(opened, 'third password:')).stdout).toBe('orca\n')
    expect(prompts()).toBe('first password:\nsecond password:\nthird password:\n')
    expect(opened.wasCancelled()).toBe(false)
    expect(isSshCredentialDeclined(TARGET)).toBe(false)
  })

  it('ends the helper and its dialog without a decline when its ssh has gone', async () => {
    const fifo = join(dir, 'alive')
    execFileSync('mkfifo', [fifo])
    // The child inherits fd 3, so the pipe ends only once the whole group is dead.
    const helperPath = writeHelper(`exec 3> "${fifo}"\necho open >&3\nsleep 600\necho late`)
    const alive = createReadStream(fifo)
    const command = new AbortController()
    const answer = requestCredential(TARGET, 'password', 'host', false, undefined, command.signal, {
      helperPath,
      prompt: 'password:'
    })
    await once(alive, 'data')
    command.abort()

    expect(await answer).toBeUndefined()
    await once(alive.resume(), 'end')
    expect(isSshCredentialDeclined(TARGET)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('a helper answer the host refuses', () => {
  let target: SshTarget
  let manager: SshConnectionManager
  let prompts: () => string

  const acceptPassword = (password: string): void =>
    writeFileSync(join(dir, 'accepted'), `${password}\n`)
  const storeInHelper = (password: string): void =>
    writeFileSync(join(dir, 'stored'), `${password}\n`)

  let dialogs: number
  const answerDialog = (value: string | null): void =>
    setSshDesktopHost({
      ...sshDesktopHost(),
      publish: (channel, payload) => {
        if (
          channel === 'ssh:credential-request' &&
          isPlainRecord(payload) &&
          typeof payload.requestId === 'string'
        ) {
          dialogs += 1
          submitCredential({ requestId: payload.requestId, value })
        }
        return true
      }
    })

  beforeEach(() => {
    // Refused answers are remembered per target for the whole process.
    target = {
      id: dir,
      label: 'host',
      host: 'host.example',
      port: 22,
      username: 'dev',
      proxyCommand: 'unused',
      identityFileNone: true,
      systemSshConnectionReuse: false
    }
    dialogs = 0
    storeInHelper('stored')
    const sshPath = join(dir, 'ssh')
    writeFileSync(
      sshPath,
      `#!/bin/sh
for arg in "$@"; do [ "$arg" = -G ] && exit 1; done
for try in 1 2 3; do
  answer=$("$SSH_ASKPASS" "password:")
  echo "$answer" >> "${join(dir, 'received')}"
  if [ "$answer" = "$(cat "${join(dir, 'accepted')}")" ]; then
    echo ORCA-SYSTEM-SSH-OK
    [ -f "${join(dir, 'session')}" ] && . "${join(dir, 'session')}"
    exit 0
  fi
  [ "$try" = 3 ] || echo 'Permission denied, please try again.' >&2
done
echo 'dev@host.example: Permission denied (password).' >&2
exit 255
`,
      { mode: 0o700 }
    )
    const mistyped = join(dir, 'mistyped')
    const helper = writeLoggingHelper(
      `if [ -f "${mistyped}" ]; then rm "${mistyped}"; echo wrong; else cat "${join(dir, 'stored')}"; fi`
    )
    prompts = helper.prompts
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', sshPath)
    vi.stubEnv('SSH_ASKPASS', helper.helperPath)
    vi.stubEnv('SSH_ASKPASS_REQUIRE', 'force')
    manager = new SshConnectionManager(createSshConnectionCallbacks())
  })

  afterEach(async () => {
    await manager.disconnect(target.id)
    clearSshCredentialDeclined(target.id)
    setSshDesktopHost(null)
  })

  const runCommand = async (connection: SshConnection): Promise<unknown> => {
    const channel = await connection.exec('true')
    channel.resume()
    return (await once(channel, 'close'))[0]
  }

  it('waits for an explicit connect, which uses a corrected helper answer', async () => {
    acceptPassword('changed')
    await expect(manager.connect(target)).rejects.toThrow('Permission denied')
    const refusedPrompts = 'password:\npassword:\npassword:\n'
    expect(prompts()).toBe(refusedPrompts)

    const refusal = await manager.connect(target).catch((error: unknown) => error)
    expect(explainedSshConnectError(refusal)).toHaveProperty(
      'message',
      `${target.label} needs you to sign in. Reconnect to sign in.`
    )
    expect
      .soft(describeRejectedSshConnect(refusal))
      .toBe(`${target.label} needs you to sign in. Reconnect to sign in.`)
    expect(prompts()).toBe(refusedPrompts)

    // What an explicit Connect does first.
    clearSshCredentialDeclined(target.id)
    storeInHelper('changed')
    target.label = 'host (passphrase)'
    const connecting = manager.connect(target)
    const inProgress = await manager.connect(target).catch((error: unknown) => error)
    await connecting
    expect
      .soft(explainedSshConnectError(inProgress))
      .toHaveProperty('message', 'Connection to host (passphrase) is already in progress')
    expect(prompts()).toBe(`${refusedPrompts}password:\n`)
    expect(dialogs).toBe(0)
    expect(isSshCredentialDeclined(target.id)).toBe(false)
  })

  it('is never sent again: the next explicit connect opens the dialog', async () => {
    acceptPassword('changed')
    await expect(manager.connect(target)).rejects.toThrow('Permission denied')
    expect(dialogs).toBe(0)

    clearSshCredentialDeclined(target.id)
    answerDialog('changed')
    const connection = await manager.connect(target)
    expect(dialogs).toBe(1)
    expect(readFileSync(join(dir, 'received'), 'utf8')).toBe('stored\nstored\nstored\nchanged\n')

    expect(await runCommand(connection)).toBe(0)
    expect(dialogs).toBe(2)
  })

  it('is used again once the user typed the same answer and the host took it', async () => {
    acceptPassword('changed')
    await expect(manager.connect(target)).rejects.toThrow('Permission denied')

    clearSshCredentialDeclined(target.id)
    acceptPassword('stored')
    answerDialog('stored')
    const connection = await manager.connect(target)
    expect(await runCommand(connection)).toBe(0)
    expect(dialogs).toBe(1)
  })

  it('is not assumed when the user cancels the dialog for a later prompt', async () => {
    const sshPath = join(dir, 'ssh')
    const script = readFileSync(sshPath, 'utf8')
    const helperPath = writeHelper('case "$1" in *code*) ;; *) echo stored ;; esac')
    vi.stubEnv('SSH_ASKPASS', helperPath)
    writeFileSync(
      sshPath,
      script.replace(
        'for try',
        '"$SSH_ASKPASS" "password:" >/dev/null\n"$SSH_ASKPASS" "code:" >/dev/null || exit 255\nfor try'
      )
    )
    answerDialog(null)
    await expect(manager.connect(target)).rejects.toThrow('cancelled')
    expect(dialogs).toBe(1)

    clearSshCredentialDeclined(target.id)
    writeFileSync(sshPath, script)
    acceptPassword('stored')
    await manager.connect(target)
    expect(dialogs).toBe(1)
  })

  it('is not sent again by later commands of a live connection', async () => {
    acceptPassword('stored')
    const connection = await manager.connect(target)
    expect(await runCommand(connection)).toBe(0)

    acceptPassword('changed')
    answerDialog('changed')
    expect(await runCommand(connection)).toBe(0)
    expect(await runCommand(connection)).toBe(0)
    expect(dialogs).toBe(2)
    expect(isSshCredentialDeclined(target.id)).toBe(false)

    storeInHelper('changed')
    expect(await runCommand(connection)).toBe(0)
    expect(dialogs).toBe(2)
    expect(readFileSync(join(dir, 'received'), 'utf8')).toBe(
      'stored\nstored\nstored\nchanged\nchanged\nchanged\n'
    )
  })

  it('is not assumed when a signed-in command fails like a refused sign-in', async () => {
    acceptPassword('stored')
    const connection = await manager.connect(target)
    const session = join(dir, 'session')

    writeFileSync(session, "echo 'deploy@inner: Permission denied (publickey).' >&2\nexit 255\n")
    expect(await runCommand(connection)).toBe(255)
    expect(isSshCredentialDeclined(target.id)).toBe(false)

    writeFileSync(join(dir, 'mistyped'), '')
    writeFileSync(session, "echo 'client_loop: send disconnect: Broken pipe' >&2\nexit 255\n")
    expect(await runCommand(connection)).toBe(255)
    expect(existsSync(join(dir, 'mistyped'))).toBe(false)
    expect(isSshCredentialDeclined(target.id)).toBe(false)

    rmSync(session)
    expect(await runCommand(connection)).toBe(0)
  })

  it('allows the repeats that one sign-in needed', async () => {
    acceptPassword('stored')
    const sshPath = join(dir, 'ssh')
    writeFileSync(
      sshPath,
      readFileSync(sshPath, 'utf8').replace(
        'for try',
        '"$SSH_ASKPASS" "password:" >/dev/null\nfor try'
      )
    )
    const connection = await manager.connect(target)
    expect(await runCommand(connection)).toBe(0)

    acceptPassword('changed')
    answerDialog('changed')
    expect(await runCommand(connection)).toBe(0)
    expect(dialogs).toBe(1)
  })

  it('is not assumed for a two-stage sign-in when the probe asked nothing', async () => {
    const sshPath = join(dir, 'ssh')
    const script = readFileSync(sshPath, 'utf8')
    writeFileSync(sshPath, script.replace('for try', 'echo ORCA-SYSTEM-SSH-OK; exit 0\nfor try'))
    const connection = await manager.connect(target)
    expect(prompts()).toBe('')

    acceptPassword('stored')
    answerDialog(null)
    writeFileSync(
      sshPath,
      script.replace('for try', '"$SSH_ASKPASS" "password:" >/dev/null\nfor try')
    )
    expect(await runCommand(connection)).toBe(0)
    expect(prompts()).toBe('password:\npassword:\n')
    expect(dialogs).toBe(0)
  })
})
