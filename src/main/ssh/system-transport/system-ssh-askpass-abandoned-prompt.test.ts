import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { connect } from 'node:net'
import { text } from 'node:stream/consumers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { requestCredential, submitCredential } from '../../ipc/ssh/ssh-passphrase'
import { setSshDesktopHost } from '../application/ssh-desktop-host'
import {
  clearSshCredentialDeclined,
  isSshCredentialDeclined
} from '../authentication/ssh-credential-decline'
import { createSystemSshAskpassBridge, type SystemSshAskpassBridge } from './system-ssh-askpass'

const TARGET = 'abandoned-prompt-host'
const dialogSchema = z.object({ requestId: z.string(), detail: z.string().optional() })
let openDialogs: z.infer<typeof dialogSchema>[] = []
let shown: string[] = []

beforeEach(() => {
  openDialogs = []
  shown = []
  setSshDesktopHost({
    publish: (channel, payload) => {
      const dialog = dialogSchema.parse(payload)
      if (channel === 'ssh:credential-request') {
        openDialogs.push(dialog)
        shown.push(dialog.detail ?? '')
      } else {
        openDialogs = openDialogs.filter((open) => open.requestId !== dialog.requestId)
      }
      return true
    },
    hasDocument: () => true,
    reposChanged: () => {},
    onHostResume: () => () => {},
    clearTargetBrowserStorage: async () => {}
  })
})

afterEach(() => {
  vi.useRealTimers()
  setSshDesktopHost(null)
  clearSshCredentialDeclined(TARGET)
})

describe.skipIf(process.platform === 'win32')('askpass prompts whose ssh has gone', () => {
  let bridge: SystemSshAskpassBridge
  const helpers: ChildProcess[] = []

  const ask = (user: string): { helper: ChildProcess; stdout: Promise<string> } => {
    const helper = spawn(bridge.env.SSH_ASKPASS!, [`${user}@host's password:`], {
      env: { ...process.env, ...bridge.env },
      stdio: ['ignore', 'pipe', 'inherit']
    })
    helpers.push(helper)
    return { helper, stdout: text(helper.stdout!) }
  }

  beforeEach(async () => {
    const attempt = new AbortController().signal
    bridge = (await createSystemSshAskpassBridge({
      fallbackHostDetail: 'host',
      requestCredential: (kind, detail, echo, abandoned) =>
        requestCredential(TARGET, kind, detail, echo, attempt, abandoned)
    }))!
    bridge.markConnected()
  })

  afterEach(async () => {
    helpers.splice(0).forEach((helper) => helper.kill('SIGKILL'))
    await bridge.dispose()
  })

  it('withdraws the dialog without a decline, so the next command can still sign in', async () => {
    const abandoned = ask('gone')
    await vi.waitFor(() => expect(openDialogs).toHaveLength(1), 5_000)
    abandoned.helper.kill('SIGHUP')
    await vi.waitFor(() => expect(openDialogs).toHaveLength(0), 5_000)
    expect(bridge.wasCancelled()).toBe(false)
    expect(isSshCredentialDeclined(TARGET)).toBe(false)

    const next = ask('next')
    await vi.waitFor(() => expect(openDialogs).toHaveLength(1), 5_000)
    submitCredential({ requestId: openDialogs[0].requestId, value: 'secret' })
    expect(await next.stdout).toBe('secret\n')
  })

  it('never opens a dialog for a request that died in the queue', async () => {
    const first = ask('first')
    await vi.waitFor(() => expect(openDialogs).toHaveLength(1), 5_000)
    // A raw client: its close proves the bridge read the request and saw it leave.
    const queued = connect(Number(bridge.env.ORCA_SSH_ASKPASS_PORT), '127.0.0.1').resume()
    const token = bridge.env.ORCA_SSH_ASKPASS_TOKEN
    queued.end(`${JSON.stringify({ token, prompt: "queued@host's password:", promptType: '' })}\n`)
    await once(queued, 'close')
    const last = ask('last')
    submitCredential({ requestId: openDialogs[0].requestId, value: 'one' })
    expect(await first.stdout).toBe('one\n')

    await vi.waitFor(() => expect(openDialogs).toHaveLength(1), 5_000)
    submitCredential({ requestId: openDialogs[0].requestId, value: 'two' })
    expect(await last.stdout).toBe('two\n')
    expect(shown).toEqual(['first@host', 'last@host'])
  })
})

describe('prompts abandoned one after another', () => {
  const abandonAfter = async (ms: number, attempt: AbortSignal) => {
    const command = new AbortController()
    const answer = requestCredential(TARGET, 'password', 'host', false, attempt, command.signal)
    vi.advanceTimersByTime(ms)
    command.abort()
    return answer
  }

  it('still declines the host once they have been ignored for the two minutes one dialog gets', async () => {
    vi.useFakeTimers()
    const attempt = new AbortController().signal
    for (let i = 0; i < 3; i += 1) {
      expect(await abandonAfter(30_000, attempt)).toBeUndefined()
      expect(isSshCredentialDeclined(TARGET)).toBe(false)
    }
    expect(await abandonAfter(30_000, attempt)).toBeNull()
    expect(isSshCredentialDeclined(TARGET)).toBe(true)
  })

  it('starts counting again after an answer', async () => {
    vi.useFakeTimers()
    const attempt = new AbortController().signal
    await abandonAfter(100_000, attempt)
    const answered = requestCredential(TARGET, 'password', 'host', false, attempt)
    submitCredential({ requestId: openDialogs[0].requestId, value: 'secret' })
    expect(await answered).toBe('secret')

    expect(await abandonAfter(100_000, attempt)).toBeUndefined()
    expect(isSshCredentialDeclined(TARGET)).toBe(false)
  })
})
