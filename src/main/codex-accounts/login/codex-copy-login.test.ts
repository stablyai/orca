import { afterEach, expect, it, vi } from 'vitest'
import { CodexAppServerRequestError } from '../../codex/app-server/codex-app-server-request-error'
import { copyCodexLoginLink } from './codex-copy-login'

const session = vi.hoisted(() => vi.fn<(options: { signal?: AbortSignal }) => Promise<void>>())
vi.mock('../../codex/app-server/codex-app-server-session', () => ({
  runCodexAppServerSession: session
}))

const signIn = (isCancelled = () => false) =>
  copyCodexLoginLink({
    command: 'codex',
    hostEnv: {},
    wsl: null,
    timeoutMs: 180_000,
    cancellation: { isCancelled, setSpawnedCancel: () => {} },
    authenticated: () => false,
    onAuthUrl: () => {},
    openAuthUrl: () => {}
  })
const silent = ({ signal }: { signal?: AbortSignal }) =>
  new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
const refusal = (message: string) =>
  new CodexAppServerRequestError(
    'account/login/start',
    -32600,
    `codex app-server account/login/start failed: ${message}`
  )

afterEach(() => vi.useRealTimers())

// Else an older Codex on Windows can't sign in at all: the box waits or the Add fails.
it('falls back to the window of an older Codex that stays silent or refuses', async () => {
  vi.useFakeTimers()
  session.mockImplementation(silent)
  const waiting = signIn()
  await vi.advanceTimersByTimeAsync(15_000)
  await expect(waiting).resolves.toBe('console')
  session.mockRejectedValue(refusal('Invalid request'))
  await expect(signIn()).resolves.toBe('console')
})

it('opens no window after a cancel, or for a login the workspace forbids', async () => {
  vi.useFakeTimers()
  session.mockImplementation(silent)
  const cancelled = expect(signIn(() => true)).rejects.toThrow('Codex sign-in was cancelled.')
  await vi.advanceTimersByTimeAsync(15_000)
  await cancelled
  session.mockRejectedValue(refusal('ChatGPT login is disabled. Use API key login instead.'))
  await expect(signIn()).rejects.toThrow('ChatGPT login is disabled')
})
