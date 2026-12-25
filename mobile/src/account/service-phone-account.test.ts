import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

// The phone's real sign-in code against a small sign-in service that keeps the real one's rules: a code
// works once, a refresh token is replaced on use, and using a replaced one again ends the sign-in.

const device = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  storage: new Map<string, string>(),
  locked: false,
  sheet: async (_pageUrl: string): Promise<{ type: string; url?: string }> => ({ type: 'cancel' })
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', constants: {} },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('expo-constants', () => ({ default: { deviceName: 'Alex’s phone' } }))
vi.mock('expo-web-browser', () => ({
  openAuthSessionAsync: (pageUrl: string) => device.sheet(pageUrl)
}))
vi.mock('expo-secure-store', () => {
  const unlocked = () => {
    if (device.locked) {
      throw new Error('keychain is locked')
    }
  }
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
    getItemAsync: async (key: string) => (unlocked(), device.keychain.get(key) ?? null),
    setItemAsync: async (key: string, value: string) => (
      unlocked(),
      void device.keychain.set(key, value)
    ),
    deleteItemAsync: async (key: string) => (unlocked(), void device.keychain.delete(key))
  }
})
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => device.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void device.storage.set(key, value),
    removeItem: async (key: string) => void device.storage.delete(key)
  }
}))

const requests: string[] = []
const signedOut: string[] = []
const service = {
  online: true,
  codes: new Map<string, { state: string }>(),
  refreshToken: '',
  ended: false,
  spent: new Set<string>(),
  issued: 0,
  beforeRefreshAnswer: async (): Promise<void> => {},
  beforeSessionAnswer: async (): Promise<void> => {},
  signOutAnswer: () => Response.json({ ok: true }),
  deletionAnswer: async (_init?: RequestInit): Promise<Response> => refused('invalid_token')
}

function issue(): Response {
  service.issued += 1
  service.refreshToken = `refresh-${service.issued}`
  return Response.json({
    accessToken: `access-${service.issued}`,
    refreshToken: service.refreshToken,
    expiresAt: Date.now() + 60 * 60_000,
    cloud: { userId: 'usr_alex', email: 'alex@example.com' },
    phonePass: { token: `pass-${service.issued}`, expiresAt: Date.now() + 135 * 60_000 }
  })
}

const refused = (error: string, status = 401) => Response.json({ error }, { status })

async function answer(url: string, init?: RequestInit): Promise<Response> {
  const route = new URL(url).pathname
  expect(route).toMatch(
    /^\/v1\/desktop\/(auth\/(clients\/orca-mobile|session|refresh|logout)|account\/deletion)$/
  )
  const path = route.replace(/^\/v1\/desktop\/(auth\/)?/, '')
  expect(init?.redirect).toBe('error')
  requests.push(path)
  if (!service.online) {
    throw new TypeError('Network request failed')
  }
  const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
  if (path === 'clients/orca-mobile') {
    return Response.json({ clientId: 'orca-mobile' })
  }
  if (path === 'session') {
    const code = service.codes.get(body.code)
    service.codes.delete(body.code)
    service.ended = false
    const session = code?.state === body.state ? issue() : refused('invalid_code')
    await service.beforeSessionAnswer()
    return session
  }
  if (path === 'refresh') {
    if (service.spent.has(body.refreshToken)) {
      service.ended = true
    }
    if (service.ended || body.refreshToken !== service.refreshToken) {
      return refused('invalid_refresh_token')
    }
    service.spent.add(body.refreshToken)
    const next = issue()
    await service.beforeRefreshAnswer()
    return next
  }
  if (path === 'account/deletion') {
    return service.deletionAnswer(init)
  }
  service.ended = true
  signedOut.push(body.refreshToken)
  return service.signOutAnswer()
}

const stateOf = (pageUrl: string) => new URL(pageUrl).searchParams.get('state') ?? ''

/** The service sends the browser back to the app with a code. */
function returnFor(pageUrl: string): string {
  const code = `code-${service.codes.size + 1}`
  service.codes.set(code, { state: stateOf(pageUrl) })
  return `orca://auth?code=${code}&state=${stateOf(pageUrl)}`
}

/** What a start of the app gives: only what is stored survives. */
async function startApp() {
  vi.resetModules()
  const { createServicePhoneAccount } = await import('./service-phone-account')
  const account = createServicePhoneAccount('https://login.example.com')
  account.start()
  return account
}

type Account = Awaited<ReturnType<typeof startApp>>

const settled = (account: Account) =>
  vi.waitFor(() => {
    const state = account.getState()
    if (state === 'unknown') {
      throw new Error('not known yet')
    }
    return typeof state === 'string' ? state : (state.account?.email ?? 'signed out')
  })

async function signedInApp(): Promise<Account> {
  const account = await startApp()
  device.sheet = async (pageUrl) => ({ type: 'success', url: returnFor(pageUrl) })
  expect(await account.signIn({ method: 'google' })).toBe('signed-in')
  return account
}

/** A sign-in whose page stays open until `close`. */
async function openPage(account: Account) {
  let page = ''
  let close = (_result: { type: string; url?: string }) => {}
  device.sheet = (pageUrl) => {
    page = pageUrl
    return new Promise((resolve) => (close = resolve))
  }
  const result = account.signIn({ method: 'google' })
  await vi.waitFor(() => expect(page).not.toBe(''))
  return { page, close, result }
}

const loginPage = (status: number, type = 'text/html; charset=utf-8') =>
  new Response('<html>Sign in to Wi-Fi</html>', {
    status,
    headers: { 'content-type': type }
  })

const requestsTo = (path: string) => requests.filter((request) => request === path).length

const logged: unknown[] = []

// The first load compiles every module; keep that out of the first test's time.
beforeAll(() => import('./service-phone-account'), 60_000)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  device.keychain.clear()
  device.storage.clear()
  device.locked = false
  Object.assign(service, { online: true, refreshToken: '', ended: false, issued: 0 })
  service.beforeRefreshAnswer = async () => {}
  service.beforeSessionAnswer = async () => {}
  service.signOutAnswer = () => Response.json({ ok: true })
  requests.length = 0
  signedOut.length = 0
  service.codes.clear()
  service.spent.clear()
  vi.stubGlobal('fetch', answer)
  logged.length = 0
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args))
  }
})

afterEach(() => {
  expect(logged).toEqual([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('takes only the return with the state it made, and takes it once', async () => {
  const account = await startApp()
  let page = ''
  let close = (_result: { type: string }) => {}
  device.sheet = (pageUrl) => {
    page = pageUrl
    return new Promise((resolve) => (close = resolve))
  }
  const signIn = account.signIn({ method: 'google' })
  await vi.waitFor(() => expect(page).not.toBe(''))

  // Another app opens our address with a code of its own.
  service.codes.set('theirs', { state: 'theirs' })
  await account.takeReturn('orca://auth?code=theirs&state=theirs')
  await account.takeReturn('orca://auth?code=theirs')
  expect(requests).not.toContain('session')

  const url = returnFor(page)
  await Promise.all([account.takeReturn(url), account.takeReturn(url)])
  await account.takeReturn(url)
  close({ type: 'dismiss' })
  expect(await signIn).toBe('signed-in')
  expect(requestsTo('session')).toBe(1)
  expect(await settled(account)).toBe('alex@example.com')

  const next = await startApp()
  await next.takeReturn(url)
  expect(requestsTo('session')).toBe(1)
  expect(await settled(next)).toBe('alex@example.com')
})

it('finishes a sign-in after the system closed the app under its page', async () => {
  const first = await startApp()
  let page = ''
  device.sheet = (pageUrl) => {
    page = pageUrl
    return new Promise(() => {})
  }
  void first.signIn({ method: 'email' })
  await vi.waitFor(() => expect(page).not.toBe(''))
  const url = returnFor(page)

  const reopened = await startApp()
  await reopened.takeReturn(url)
  expect(await settled(reopened)).toBe('alex@example.com')
  expect(await reopened.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-1' })
})

it('says after a restart why the sign-in it came back from failed', async () => {
  const first = await startApp()
  let page = ''
  device.sheet = (pageUrl) => {
    page = pageUrl
    return new Promise(() => {})
  }
  void first.signIn({ method: 'google' })
  await vi.waitFor(() => expect(page).not.toBe(''))

  const reopened = await startApp()
  const url = `orca://auth?error=sso_required&state=${stateOf(page)}`
  expect(await reopened.takeReturn(url)).toBe('company-required')
  expect(await reopened.takeReturn(url)).toBeNull()
  await settled(reopened)
  expect(reopened.getState()).toMatchObject({ account: null, lastProblem: 'company-required' })
})

it('refreshes once for callers that ask together, and keeps the token that works', async () => {
  const account = await signedInApp()
  vi.setSystemTime(Date.now() + 56 * 60_000)
  const tokens = await Promise.all([account.freshToken(), account.freshToken()])
  expect(tokens).toMatchObject([
    { status: 'ok', accessToken: 'access-2', phonePass: { token: 'pass-2' } },
    { status: 'ok', accessToken: 'access-2' }
  ])
  expect(requestsTo('refresh')).toBe(1)

  vi.setSystemTime(Date.now() + 56 * 60_000)
  const restarted = await startApp()
  expect(await restarted.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-3' })
})

it('never spends a refresh token it could not store', async () => {
  const account = await signedInApp()
  vi.setSystemTime(Date.now() + 56 * 60_000)
  service.beforeRefreshAnswer = async () => void (device.locked = true)
  expect(await account.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-2' })
  vi.setSystemTime(Date.now() + 61 * 60_000)
  expect(await account.freshToken()).toEqual({ status: 'unavailable' })
  expect(requestsTo('refresh')).toBe(1)

  device.locked = false
  service.beforeRefreshAnswer = async () => {}
  expect(await account.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-3' })
})

it('stays signed out when the sign-out comes during a refresh', async () => {
  const account = await signedInApp()
  vi.setSystemTime(Date.now() + 56 * 60_000)
  service.beforeRefreshAnswer = () => account.signOut()
  expect(await account.freshToken()).toEqual({ status: 'signed-out' })
  expect(await settled(account)).toBe('signed out')
  await vi.waitFor(() => expect(service.ended).toBe(true))
  await vi.waitFor(() => expect(device.keychain.size).toBe(0))
  expect(await settled(await startApp())).toBe('signed out')
})

it('signs out without a connection, and tells the service once there is one', async () => {
  const account = await signedInApp()
  service.online = false
  await account.signOut()
  expect(await settled(account)).toBe('signed out')
  await vi.waitFor(() => expect(requestsTo('logout')).toBe(1))
  expect([...device.keychain.values()].join()).not.toContain('access-1')
  expect(service.ended).toBe(false)

  service.online = true
  await startApp()
  await vi.waitFor(() => expect(service.ended).toBe(true))
  await vi.waitFor(() => expect(device.keychain.size).toBe(0))
})

it('stays signed in while the service cannot be reached, and ends only on its word', async () => {
  const account = await signedInApp()
  service.online = false
  vi.setSystemTime(Date.now() + 61 * 60_000)
  expect(await account.freshToken()).toEqual({ status: 'unavailable' })
  expect(await settled(account)).toBe('alex@example.com')

  vi.stubGlobal('fetch', async () => new Response('<html>Sign in to Wi-Fi</html>', { status: 401 }))
  expect(await account.freshToken()).toEqual({ status: 'unavailable' })
  expect(await settled(account)).toBe('alex@example.com')

  vi.stubGlobal('fetch', answer)
  Object.assign(service, { online: true, ended: true })
  expect(await account.freshToken()).toEqual({ status: 'signed-out' })
  expect(await settled(account)).toBe('signed out')
})

it('does not take an unreadable keychain for signed out', async () => {
  await signedInApp()
  device.locked = true
  const account = await startApp()
  expect(await settled(account)).toBe('off')
  expect(await account.freshToken()).toEqual({ status: 'unavailable' })
  device.locked = false
  expect(await account.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-1' })
  expect(await settled(account)).toBe('alex@example.com')
})

it('does not bring back an account from before the app was reinstalled', async () => {
  await signedInApp()
  device.storage.clear()
  const reinstalled = await startApp()
  expect(await settled(reinstalled)).toBe('signed out')
  device.locked = true
  await expect(reinstalled.signIn({ method: 'google' })).rejects.toThrow('keychain is locked')
  device.locked = false
  expect(await settled(await startApp())).toBe('signed out')
})

it('says there is no connection instead of opening a page', async () => {
  const account = await startApp()
  await settled(account)
  service.online = false
  device.sheet = () => Promise.reject(new Error('the page must not open'))
  expect(await account.signIn({ method: 'google' })).toBe('unreachable')
})

it('lets a second sign-in at the same time do nothing', async () => {
  const account = await startApp()
  let pages = 0
  const url = Promise.withResolvers<string>()
  const first = Promise.withResolvers<{ type: string; url?: string }>()
  device.sheet = (pageUrl) => {
    pages += 1
    url.resolve(returnFor(pageUrl))
    return first.promise
  }
  const signIn = account.signIn({ method: 'google' })
  expect(await account.signIn({ method: 'github' })).toBe('cancelled')
  first.resolve({ type: 'success', url: await url.promise })
  expect(await signIn).toBe('signed-in')
  expect(pages).toBe(1)
})

it('gives the outcome of a link that comes just after the sheet closed', async () => {
  const account = await startApp()
  const { page, close, result } = await openPage(account)
  close({ type: 'dismiss' })
  await account.takeReturn(`orca://auth?error=sso_required&state=${stateOf(page)}`)
  expect(await result).toBe('company-required')
})

it('shows the outcome of a return after a cold start without a connection', async () => {
  const { page } = await openPage(await startApp())
  service.online = false
  const reopened = await startApp()
  expect(await settled(reopened)).toBe('off')
  expect(await reopened.takeReturn(returnFor(page))).toBe('unreachable')
  expect(reopened.getState()).toMatchObject({ account: null, lastProblem: 'unreachable' })
})

it.each([204, 401, 404])(
  'stops telling the service of a sign-out it answers %i',
  async (status) => {
    const account = await signedInApp()
    service.signOutAnswer = () => new Response(null, { status })
    await account.signOut()
    await vi.waitFor(() => expect(device.keychain.size).toBe(0))
  }
)

it('does not take a Wi-Fi login page for the service', async () => {
  const account = await signedInApp()
  for (const page of [loginPage(200), loginPage(404), loginPage(200, 'text/plain')]) {
    vi.stubGlobal('fetch', async () => page.clone())
    device.sheet = () => Promise.reject(new Error('the page must not open'))
    expect(await account.signIn({ method: 'google' })).toBe('unreachable')
  }
  const told = vi.fn(async () => loginPage(404))
  vi.stubGlobal('fetch', told)
  await account.signOut()
  await vi.waitFor(() => expect(told).toHaveBeenCalled())
  vi.stubGlobal('fetch', answer)
  await startApp()
  await vi.waitFor(() => expect(signedOut).toEqual(['refresh-1']))
})

it('ends the sign-in that another one replaces', async () => {
  const account = await signedInApp()
  expect(await account.signIn({ method: 'github' })).toBe('signed-in')
  await vi.waitFor(() => expect(signedOut).toEqual(['refresh-1']))
  expect(await account.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-2' })
})

it('ends a sign-in that finishes after another one started', async () => {
  const account = await startApp()
  const first = await openPage(account)
  first.close({ type: 'cancel' })
  expect(await first.result).toBe('cancelled')

  const answered = Promise.withResolvers<void>()
  service.beforeSessionAnswer = () => answered.promise
  const late = account.takeReturn(returnFor(first.page))
  await vi.waitFor(() => expect(requestsTo('session')).toBe(1))
  const second = await openPage(account)
  answered.resolve()
  await late
  await vi.waitFor(() => expect(signedOut).toEqual(['refresh-1']))
  expect(await settled(account)).toBe('signed out')

  second.close({ type: 'success', url: returnFor(second.page) })
  expect(await second.result).toBe('signed-in')
  expect(await account.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-2' })
})

it('replaces a refused token once, and not one that is new', async () => {
  const account = await signedInApp()
  expect(await account.freshToken('access-1')).toMatchObject({ accessToken: 'access-1' })
  expect(requestsTo('refresh')).toBe(0)
  vi.setSystemTime(Date.now() + 61_000)
  expect(await account.freshToken('access-1')).toMatchObject({ accessToken: 'access-2' })
  expect(await account.freshToken('access-1')).toMatchObject({ accessToken: 'access-2' })
  expect(requestsTo('refresh')).toBe(1)
})

it('forgets at the next start a sign-in that was never finished', async () => {
  const { page } = await openPage(await startApp())
  const url = returnFor(page)
  vi.setSystemTime(Date.now() + 14 * 60_000)
  await settled(await startApp())
  expect(device.keychain.size).toBe(1)
  vi.setSystemTime(Date.now() + 2 * 60_000)
  const reopened = await startApp()
  await settled(reopened)
  expect(device.keychain.size + device.storage.size).toBe(0)
  await reopened.takeReturn(url)
  expect(requestsTo('session')).toBe(0)
})

const deletionPreview = {
  email: 'alex@example.com',
  blocked: false,
  blockerReason: null,
  teams: []
}
const sentWith = (init?: RequestInit) => new Headers(init?.headers).get('authorization')

it('deletes the account with a proof of this sign-in, and signs out', async () => {
  const account = await signedInApp()
  const asked: unknown[] = []
  service.deletionAnswer = async (init) => {
    asked.push([sentWith(init), init?.method ?? 'GET', init?.body])
    return init?.body
      ? Response.json({ status: 'deleting' }, { status: 202 })
      : Response.json(deletionPreview)
  }
  expect(await account.previewDeletion()).toEqual({ status: 'ok', preview: deletionPreview })
  expect(await settled(account)).toBe('alex@example.com')
  expect(await account.startDeletion('alex@example.com')).toEqual({ status: 'deleting' })
  expect(asked).toEqual([
    ['Bearer access-1', 'GET', undefined],
    ['Bearer access-1', 'POST', '{"email":"alex@example.com","refreshToken":"refresh-1"}']
  ])
  expect(await settled(account)).toBe('signed out')
})

it('asks once more with a new token when the first is refused', async () => {
  const account = await signedInApp()
  vi.setSystemTime(Date.now() + 2 * 60_000)
  service.deletionAnswer = async (init) =>
    sentWith(init) === 'Bearer access-2' ? Response.json(deletionPreview) : refused('invalid_token')
  expect(await account.previewDeletion()).toMatchObject({ status: 'ok' })
  expect(requestsTo('account/deletion')).toBe(2)
})

it.each([
  ['a lost answer', () => Promise.reject(new TypeError('Network request failed')), undefined],
  ['a page in between', async () => loginPage(200), undefined],
  ['a server fault', async () => Response.json({ status: 'deleting' }, { status: 500 }), undefined],
  ['a fault that names a refusal', async () => refused('email_mismatch', 502), undefined],
  ['a wrong email', async () => refused('email_mismatch', 400), 'email_mismatch'],
  ['a refused sign-in', async () => refused('invalid_grant'), 'reconnect_required'],
  ['too many tries', async () => new Response('Slow down', { status: 429 }), 'rate_limited']
])('stays signed in when a deletion ends in %s', async (_name, deletionAnswer, errorCode) => {
  const account = await signedInApp()
  service.deletionAnswer = deletionAnswer
  const result = await account.startDeletion('alex@example.com')
  expect(result).toMatchObject({ status: 'failed' })
  expect('errorCode' in result && result.errorCode).toBe(errorCode)
  expect(await settled(account)).toBe('alex@example.com')
})

it('sends no deletion without a connection for a token', async () => {
  const account = await signedInApp()
  service.online = false
  vi.setSystemTime(Date.now() + 61 * 60_000)
  // Not refused, so nothing is said about the account.
  expect(await account.startDeletion('alex@example.com')).toEqual({
    status: 'failed',
    error: 'no_answer'
  })
  expect(requestsTo('account/deletion')).toBe(0)
})

const deleted = () => Response.json({ status: 'deleting' }, { status: 202 })
const proofsSent = (inits: (RequestInit | undefined)[]) =>
  inits.map((init) => [sentWith(init), JSON.parse(String(init?.body)).refreshToken])

/** Holds each deletion until the test answers it. */
function heldDeletions() {
  const sent: (RequestInit | undefined)[] = []
  const answers: ((response: Response) => void)[] = []
  service.deletionAnswer = (init) => {
    sent.push(init)
    return new Promise((resolve) => answers.push(resolve))
  }
  return { sent, answers }
}

it('keeps nothing of a deleted account on the phone', async () => {
  const account = await signedInApp()
  service.deletionAnswer = async () => ((service.online = false), deleted())
  await account.startDeletion('alex@example.com')
  expect(device.keychain.size + device.storage.size).toBe(0)
  expect(requestsTo('logout')).toBe(0)
})

it.each([
  ['goes through', deleted],
  ['is refused for its token', () => refused('invalid_token')]
])('leaves the next sign-in alone when a deletion of the last one %s', async (_name, last) => {
  const account = await signedInApp()
  vi.setSystemTime(Date.now() + 2 * 60_000)
  const { sent, answers } = heldDeletions()
  const deletion = account.startDeletion('alex@example.com')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect(await account.signIn({ method: 'github' })).toBe('signed-in')
  answers[0](last())
  await deletion
  expect(proofsSent(sent)).toEqual([['Bearer access-1', 'refresh-1']])
  expect(signedOut).not.toContain('refresh-2')
  expect(await account.freshToken()).toMatchObject({ status: 'ok', accessToken: 'access-2' })
})

it.each([
  ['a deletion goes through', async () => {}, 'signed-in'],
  [
    'the person signs out',
    (account: Awaited<ReturnType<typeof startApp>>) => account.signOut(),
    'failed'
  ]
])('lets an open sign-in page end as it should when %s', async (_name, signOut, end) => {
  const account = await signedInApp()
  const { sent, answers } = heldDeletions()
  const deletion = account.startDeletion('alex@example.com')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  const next = await openPage(account)
  await signOut(account)
  answers[0](deleted())
  await deletion
  next.close({ type: 'success', url: returnFor(next.page) })
  expect(await next.result).toBe(end)
})

it('sends one deletion for a double tap', async () => {
  const account = await signedInApp()
  const { sent, answers } = heldDeletions()
  const taps = [1, 2].map(() => account.startDeletion('alex@example.com'))
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  answers[0](deleted())
  expect(await Promise.all(taps)).toEqual([{ status: 'deleting' }, { status: 'deleting' }])
  expect(sent).toHaveLength(1)
})

it.each([
  ['a token too new to replace', 0, 'invalid_token'],
  ['a refused proof', 2 * 60_000, 'invalid_grant']
])('does not send again after %s', async (_name, ageMs, code) => {
  const account = await signedInApp()
  vi.setSystemTime(Date.now() + ageMs)
  service.deletionAnswer = async () => refused(code)
  const result = await account.startDeletion('alex@example.com')
  expect(result).toMatchObject({ errorCode: 'reconnect_required' })
  expect(requestsTo('account/deletion')).toBe(1)
  expect(requestsTo('refresh')).toBe(0)
})

it('stores nothing about a deletion, so a closed app starts fresh', async () => {
  const account = await signedInApp()
  const stored = [...device.keychain, ...device.storage]
  const { sent } = heldDeletions()
  void account.startDeletion('alex@example.com')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect([...device.keychain, ...device.storage]).toEqual(stored)
})

it('ends a sign-in only once, with its newest token, when its deletion hit a problem', async () => {
  const account = await signedInApp()
  const problem = () => Response.json({ status: 'started_with_problem' }, { status: 202 })
  // Old enough to be renewed for the deletion.
  vi.setSystemTime(Date.now() + 61 * 60_000)
  const { sent, answers } = heldDeletions()
  const deletion = account.startDeletion('alex@example.com')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  answers[0](problem())
  await deletion
  await vi.waitFor(() => expect(signedOut).toEqual(['refresh-2']))

  Object.assign(service, { ended: false })
  const again = await signedInApp()
  const late = again.startDeletion('alex@example.com')
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  await again.signOut()
  await vi.waitFor(() => expect(signedOut).toHaveLength(2))
  answers[1](problem())
  await late
  await settled(again)
  expect(signedOut).toHaveLength(2)
})

it('sends nothing for an empty email', async () => {
  const account = await signedInApp()
  expect(await account.startDeletion(' ')).toMatchObject({ status: 'failed' })
  expect(requestsTo('account/deletion')).toBe(0)
})
