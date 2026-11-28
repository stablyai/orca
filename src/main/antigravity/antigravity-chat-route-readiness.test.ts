import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AcpHostBackendInput } from '../acp/launch/acp-launch-contract'
import { AcpAuthRequiredError, AcpRequestTimeoutError } from '../acp/transport/acp-errors'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { signedOutAsUnavailable } from '../acp/discovery/acp-listing-signed-out'
import { acpPromptFailureEnding, acpSignInRequiredFailure } from '../acp/turns/acp-prompt-failure'
import { agyCredentialPresence } from './agy-credential-presence'
import { antigravityAgySignIn, noteAgyLoginChanged } from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { forgetAntigravityHostAcpChecks } from './antigravity-host-acp'

vi.mock('./agy-credential-presence', () => ({ agyCredentialPresence: vi.fn() }))

/** How agy answers each session listing, in order; the last repeats. */
const answers: ('authRequired' | 'ok' | 'unanswered')[] = []
let listings = 0
/** Runs while agy answers a listing, as something else would meanwhile. */
let duringListing: (() => void) | null = null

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
      duringListing?.()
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
  antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  answers.length = 0
  listings = 0
  duringListing = null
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
  // Replay the incident (runs 8 s and 27 s apart) and keep going past any confirmation window;
  // checks are 15 s or more apart, so each one asks agy again.
  answers.push('authRequired', 'authRequired', 'authRequired', 'authRequired', 'ok')

  expect(await checksAt(0, 20, 61, 121, 142, 143)).toEqual([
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

// "Ship the smaller fix": absence only decides that agy isn't asked for sessions; nothing shows
// it, and nothing starts a sign-in or holds a send because of it.
it('keeps a definitely absent store internal: unknown, and agy is not asked for sessions', async () => {
  vi.mocked(agyCredentialPresence).mockResolvedValue('absent')
  expect(await antigravityAgySignIn(input)).toBe('unknown')
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
  // The store is read as the chat's launch would see it, not with Orca's own environment.
  expect(agyCredentialPresence).toHaveBeenCalledWith(input.homePath, expect.any(Object))

  vi.mocked(agyCredentialPresence).mockResolvedValue('locked')
  expect(await antigravityAgySignIn(input)).toBe('unknown')
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
  expect(listings).toBe(0)
})

// The keyring-fallback marker settles neither store: agy is asked, as before, and only its
// answer counts.
it('asks agy when the store is unsettled, and believes only its answer', async () => {
  vi.mocked(agyCredentialPresence).mockResolvedValue('unsettled' as never)
  answers.push('ok')
  expect(await antigravityAgySignIn(input)).toBe('signedIn')
  expect(listings).toBe(1)
})

const refused = () => new AcpAuthRequiredError('Authentication required')

// A cached signed-in answer must not outlive what a real listing, start or prompt just heard.
const realCallers: [string, () => unknown][] = [
  [
    'listing',
    () => {
      try {
        signedOutAsUnavailable(ANTIGRAVITY_ACP_DIALECT)(refused())
      } catch {
        // The listing still fails; only its side effect matters here.
      }
    }
  ],
  ['start', () => acpSignInRequiredFailure(ANTIGRAVITY_ACP_DIALECT, refused())],
  ['prompt', () => acpPromptFailureEnding(ANTIGRAVITY_ACP_DIALECT, refused(), Date.now())]
]

it.each(realCallers)('drops the cached signed-in answer when a real %s is refused', async (_, refuse) => {
  answers.push('ok', 'authRequired')
  expect(await checksAt(0)).toEqual(['signedIn'])
  expect(antigravityChatSignIn.get().value.auth).toBe('signedIn')

  refuse()
  // Shown at once, before anything checks again.
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
  expect(await checksAt(1)).toEqual(['unknown'])
  expect(listings).toBe(2)
})

// Dropping settled negatives must not let every caller start agy again.
it('starts agy at most once per 15 s after a refused check, answering unknown meanwhile', async () => {
  answers.push('authRequired', 'ok')
  expect(await checksAt(0, 5, 14)).toEqual(['unknown', 'unknown', 'unknown'])
  expect(listings).toBe(1)
  expect(await checksAt(16)).toEqual(['signedIn'])
  expect(listings).toBe(2)
})

it('shares one agy check between concurrent callers', async () => {
  answers.push('ok')
  expect(await Promise.all([antigravityAgySignIn(input), antigravityAgySignIn(input)])).toEqual([
    'signedIn',
    'signedIn'
  ])
  expect(listings).toBe(1)
})

it('ignores an answer for the previous login', async () => {
  answers.push('ok')
  duringListing = noteAgyLoginChanged
  await antigravityAgySignIn(input)
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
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
