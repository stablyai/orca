import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AcpHostBackendInput } from '../acp/launch/acp-launch-contract'
import { AcpAuthRequiredError, AcpRequestTimeoutError } from '../acp/transport/acp-errors'
import { agyCredentialPresence } from './agy-credential-presence'
import { antigravityAgySignIn, noteAgyLoginChanged } from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { forgetAntigravityHostAcpChecks } from './antigravity-host-acp'

vi.mock('./agy-credential-presence', () => ({ agyCredentialPresence: vi.fn() }))

/** How agy answers each session listing, in order; the last repeats. */
const answers: ('authRequired' | 'ok' | 'unanswered')[] = []
let listings = 0

vi.mock('./antigravity-acp-runtime-probe', () => ({
  initializeAntigravityAcp: async (
    _launch: unknown,
    _timeoutMs: number,
    _signal: AbortSignal | undefined,
    check: (connection: unknown, initialized: unknown, folder: string) => Promise<void>
  ) => {
    const initialized = {
      protocolVersion: 1,
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {}, resume: {} },
        _meta: { antigravity: { systemPrompt: { append: true } } }
      }
    }
    const listSessions = async () => {
      const answer = answers[Math.min(listings, answers.length - 1)]
      listings += 1
      // agy's own log in the incident: "Keyring LoadStoredToken timed out after 5s, falling back
      // to file storage", then "Please sign in".
      if (answer === 'authRequired') {
        throw new AcpAuthRequiredError('Authentication required')
      }
      if (answer === 'unanswered') {
        throw new AcpRequestTimeoutError('session/list', 5_000)
      }
      return { sessions: [] }
    }
    await check({ listSessions }, initialized, tmpdir())
    return initialized
  }
}))

const input: AcpHostBackendInput = {
  command: process.execPath,
  homePath: tmpdir(),
  env: {},
  envToDelete: [],
  stateDirectory: tmpdir(),
  settings: { antigravityChatAuth: { method: 'oauth-personal' } },
  startsProgram: true
}

const start = Date.parse('2026-11-27T21:56:29Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  vi.mocked(agyCredentialPresence).mockResolvedValue('present')
  noteAgyLoginChanged()
  answers.length = 0
  listings = 0
})

afterEach(() => {
  forgetAntigravityHostAcpChecks()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const atSeconds = (seconds: number) => vi.setSystemTime(start + seconds * 1000)

/** agy's sign-in as each check finds it, one check per time given. */
async function checksAt(...times: number[]) {
  const seen = []
  for (const seconds of times) {
    atSeconds(seconds)
    seen.push(await antigravityAgySignIn(input))
  }
  return seen
}

it('leaves repeated auth-required answers unknown until agy answers successfully', async () => {
  // Replay the incident and extend the spacing past the discarded confirmation window.
  answers.push('authRequired', 'authRequired', 'authRequired', 'authRequired', 'ok')

  expect(await checksAt(0, 8, 61, 121, 122, 123)).toEqual([
    'unknown',
    'unknown',
    'unknown',
    'unknown',
    'signedIn',
    'signedIn'
  ])
  expect(listings).toBe(5)
  expect(antigravityChatSignIn.get().value.auth).toBe('signedIn')
})

it('replaces a previously definite absence when the store becomes unreadable', async () => {
  vi.mocked(agyCredentialPresence).mockResolvedValue('absent')
  expect(await antigravityAgySignIn(input)).toBe('signedOut')
  expect(antigravityChatSignIn.get().value.auth).toBe('signedOut')

  vi.mocked(agyCredentialPresence).mockResolvedValue('locked')
  expect(await antigravityAgySignIn(input)).toBe('unknown')
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
  expect(listings).toBe(0)
})

it.each([
  { method: 'gemini-api-key' },
  { method: 'agent-platform' }
] as const)('ignores the missing Google login for $method', async (antigravityChatAuth) => {
  vi.mocked(agyCredentialPresence).mockResolvedValue('absent')
  answers.push('authRequired')
  const nonGoogle = { ...input, settings: { antigravityChatAuth } }
  expect(await antigravityAgySignIn(nonGoogle)).toBe('unknown')
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
})

it('leaves a gateway auth-required answer unknown', async () => {
  vi.mocked(agyCredentialPresence).mockResolvedValue('absent')
  answers.push('authRequired')
  const gateway = { ...input, env: { AGY_LLM_GATEWAY_URL: 'https://example.invalid' } }
  expect(await antigravityAgySignIn(gateway)).toBe('unknown')
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
})

it('logs the load average and concurrent agent starts when an agy request times out', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  answers.push('unanswered')
  expect(await antigravityAgySignIn(input)).toBe('unknown')
  const logged = warn.mock.calls.find(([message]) => String(message).includes('[agent-readiness]'))
  expect(logged?.[1]).toMatchObject({
    what: 'probe',
    loadAverage: expect.any(Array),
    agentStartsInFlight: expect.any(Number)
  })
})
