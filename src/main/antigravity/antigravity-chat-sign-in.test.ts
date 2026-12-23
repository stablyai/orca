import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { isUnsupportedAgyLoginCommand } from './antigravity-sign-in-failure'
import {
  antigravitySignInHoldsNativeLogin,
  cancelAntigravityChatSignIn,
  completeAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn,
  subscribeAntigravityChatSignIn
} from './antigravity-chat-sign-in'
import { waitAntigravityChatSignIn } from './antigravity-chat-sign-in-wait'

const agy = vi.hoisted((): { spawned: unknown; queue: unknown[]; args: string[][] } => ({
  spawned: undefined,
  queue: [],
  args: []
}))
vi.mock('@orca/process-host', () => ({
  spawnProcess: (spec: { args: string[] }) => {
    agy.args.push(spec.args)
    return agy.queue.shift() ?? agy.spawned
  }
}))

const fakeAgy = () =>
  Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn()
  })

afterEach(() => {
  vi.restoreAllMocks()
})

const LINK =
  'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=stateVal99'

it('logs and shows why agy failed after the sign-in link', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn()
  })
  agy.spawned = child
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const owner = 'client'
  const failed = vi.fn()
  const { flowId } = startAntigravityChatSignIn(
    {
      agy: async () => ({ command: 'agy', env: {} }),
      signedIn: vi.fn(),
      afterFailedSignIn: failed
    },
    owner
  )
  child.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('waiting'))
  await completeAntigravityChatSignIn(owner, flowId, '4/0AeanS0secretCode12345')
  child.stderr.write(
    'Error: couldn\'t log in: token exchange failed: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host\n'
  )
  child.emit('close', 1, null)
  await vi.waitFor(() => expect(failed).toHaveBeenCalled())

  expect(readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    phase: 'failed',
    error:
      'Google sign-in for Antigravity failed: token exchange failed: dial tcp: lookup oauth2.googleapis.com: no such host. Start sign-in again.'
  })
  expect(warn).toHaveBeenCalledOnce()
  const logged = String(warn.mock.calls[0]![0])
  expect(logged).toMatch(
    /^\[antigravity\] agy login --no-browser exited after sign-in link \(code 1\): /
  )
  expect(logged).toContain('no such host')
  expect(logged).not.toContain('stateVal99')
})

it('falls back to agy acp --login once, only when agy predates agy login and the flow still runs', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const owner = 'client'
  const host = { agy: vi.fn(async () => ({ command: 'agy', env: {} })), signedIn: vi.fn() }
  const start = async (children: ReturnType<typeof fakeAgy>[]) => {
    await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
    agy.queue = children
    agy.args = []
    host.agy.mockClear()
    return startAntigravityChatSignIn(host, owner).flowId
  }

  const [modern, legacy] = [fakeAgy(), fakeAgy()]
  await start([modern, legacy])
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  modern.stderr.write('Error: unknown command "login" for "agy"\n')
  modern.emit('close', 1, null)
  await vi.waitFor(() => expect(agy.args).toHaveLength(2))
  legacy.emit('close', 0, null)
  await vi.waitFor(() => expect(host.signedIn).toHaveBeenCalledOnce())
  expect(agy.args).toEqual([
    ['login', '--no-browser'],
    ['acp', '--login']
  ])
  expect(host.agy).toHaveBeenCalledOnce()

  // A killed agy is no proof it predates `agy login`, whatever it printed.
  const killed = fakeAgy()
  await start([killed, fakeAgy()])
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  killed.stderr.write('Error: unknown flag: --no-browser\n')
  killed.emit('close', null, 'SIGTERM')
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('failed'))
  expect(agy.args).toEqual([['login', '--no-browser']])

  // A real failure of `agy login` is shown, never retried through the legacy command.
  const refused = fakeAgy()
  await start([refused, fakeAgy()])
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  refused.stderr.write('Error: billing plan selection is required\n')
  refused.emit('close', 1, null)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('failed'))
  expect(readAntigravityChatSignInStatus(owner).flow?.error).toContain('billing plan')
  expect(agy.args).toEqual([['login', '--no-browser']])

  // Interactive multi-plan Enterprise accounts print a plan prompt then exit "login cancelled" on EOF.
  const multiPlan = fakeAgy()
  const multiPlanFlowId = await start([multiPlan])
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  multiPlan.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('waiting'))
  await completeAntigravityChatSignIn(owner, multiPlanFlowId, '4/0AeanS0secretCode12345')
  multiPlan.stdout.write(
    'Select a plan for user@corp.com:\n  1. Personal\n  2. Gemini Enterprise\nEnter plan number (1-2, or q to cancel): '
  )
  multiPlan.stderr.write('Error: login cancelled\n')
  multiPlan.emit('close', 1, null)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('failed'))
  expect(readAntigravityChatSignInStatus(owner).flow?.error).toContain('billing plan')

  // Cancelling stops the flow even when agy's last words look like an older CLI.
  const cancelled = fakeAgy()
  const flowId = await start([cancelled, fakeAgy()])
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  const stopping = cancelAntigravityChatSignIn(owner, flowId)
  cancelled.stderr.write('Error: unknown command "login" for "agy"\n')
  cancelled.emit('close', 1, null)
  await stopping
  expect(agy.args).toEqual([['login', '--no-browser']])
})

it('takes only a refusal of agy login itself as an older agy', () => {
  const refusals = [
    'Error: unknown command "login" for "agy"',
    'Error: unexpected argument "login".',
    'Error: unknown flag: --no-browser',
    'flag provided but not defined: -no-browser'
  ]
  const others = [
    'Error: unexpected argument "other".',
    'Error: unknown flag: --no-browser-extra',
    'flag provided but not defined: -other',
    'Error: billing plan selection is required'
  ]
  expect([...refusals, ...others].map(isUnsupportedAgyLoginCommand)).toEqual([
    true,
    true,
    true,
    true,
    false,
    false,
    false,
    false
  ])
})

it('delivers the Google verification URL only to the client that started the sign-in flow', async () => {
  const owner = 'verify-owner'
  const verifyUrl =
    'https://accounts.google.com/v3/signin/continue?plt=AKgnsbOwnerOnly&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser'
  const proc = fakeAgy()
  agy.queue = [proc]
  const { flowId } = startAntigravityChatSignIn(
    { agy: async () => ({ command: '/usr/local/bin/agy', env: {} }), signedIn: () => {} },
    owner
  )
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  proc.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('waiting'))
  await completeAntigravityChatSignIn(owner, flowId, '4/0AeanS0secretCode12345')
  proc.stderr.write(
    `Error: Account verification is required for your personal Antigravity plan. Verify your account to continue.\nVerify:\n${verifyUrl}\n`
  )
  proc.emit('close', 1, null)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('failed'))

  expect(readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    flowId,
    phase: 'failed',
    verificationRequired: true,
    verificationUrl: verifyUrl
  })
  const otherClient = readAntigravityChatSignInStatus('other-client').flow
  expect(otherClient).toMatchObject({
    flowId: null,
    phase: 'failed',
    verificationRequired: true
  })
  expect(otherClient?.verificationUrl).toBeUndefined()
})

it('lets only the starting client wait, and answers signedIn once the added account is saved', async () => {
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  const owner = 'cli-owner'
  const saved = Promise.withResolvers<void>()
  const signedIn = vi.fn(() => saved.promise)
  const proc = fakeAgy()
  agy.queue = [proc]
  agy.args = []
  const { flowId } = startAntigravityChatSignIn(
    { agy: async () => ({ command: 'agy', env: {} }), signedIn },
    owner,
    'changeAccount'
  )
  await expect(waitAntigravityChatSignIn('other-client', flowId, 0)).rejects.toThrow(
    'no longer active'
  )

  const linked = waitAntigravityChatSignIn(
    owner,
    flowId,
    readAntigravityChatSignInStatus(owner).revision
  )
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  proc.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
  expect((await linked).flow).toMatchObject({ flowId, phase: 'waiting', url: LINK })

  await completeAntigravityChatSignIn(owner, flowId, '4/0AeanS0secretCode12345')
  const order: string[] = []
  const finished = waitAntigravityChatSignIn(
    owner,
    flowId,
    readAntigravityChatSignInStatus(owner).revision
  )
  void finished.then(() => order.push('answered'))
  proc.emit('close', 0, null)
  await vi.waitFor(() => expect(signedIn).toHaveBeenCalled())
  order.push('saved')
  saved.resolve()
  expect((await finished).flow?.phase).toBe('signedIn')
  expect(order).toEqual(['saved', 'answered'])
})

it('ends failed, not signedIn, when the account it signed in is not saved', async () => {
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const owner = 'cli-owner'
  const proc = fakeAgy()
  agy.queue = [proc]
  agy.args = []
  const signedIn = vi.fn(async () => {
    throw new Error('The account vault could not be written.')
  })
  const { flowId } = startAntigravityChatSignIn(
    { agy: async () => ({ command: 'agy', env: {} }), signedIn },
    owner,
    'changeAccount'
  )
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  proc.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('waiting'))
  await completeAntigravityChatSignIn(owner, flowId, '4/0AeanS0secretCode12345')
  const finished = waitAntigravityChatSignIn(
    owner,
    flowId,
    readAntigravityChatSignInStatus(owner).revision
  )
  proc.emit('close', 0, null)

  expect((await finished).flow).toMatchObject({
    phase: 'failed',
    error: expect.stringContaining('The account vault could not be written.')
  })
})

it('answers a sign-in still saving its account as verifying, however long the save takes, then its end at a newer revision', async () => {
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  vi.useFakeTimers()
  try {
    const owner = 'cli-owner'
    const saved = Promise.withResolvers<void>()
    const proc = fakeAgy()
    agy.queue = [proc]
    agy.args = []
    const { flowId } = startAntigravityChatSignIn(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: () => saved.promise },
      owner,
      'changeAccount'
    )
    await vi.waitFor(() => expect(agy.args).toHaveLength(1))
    proc.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
    await vi.waitFor(() =>
      expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('waiting')
    )
    await completeAntigravityChatSignIn(owner, flowId, '4/0AeanS0secretCode12345')
    const saving = waitAntigravityChatSignIn(
      owner,
      flowId,
      readAntigravityChatSignInStatus(owner).revision
    )
    proc.emit('close', 0, null)
    // The CLI gives each wait 60 s.
    await vi.advanceTimersByTimeAsync(60_000)
    const answer = await saving
    expect(answer.flow?.phase).toBe('verifying')

    // A client that holds that answer and asks again is held while the save runs, not answered at once.
    const finished = waitAntigravityChatSignIn(owner, flowId, answer.revision)
    const answered = vi.fn()
    void finished.then(answered)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(answered).not.toHaveBeenCalled()
    saved.resolve()
    const done = await finished
    expect(done.flow?.phase).toBe('signedIn')
    // Clients drop an answer whose revision they already hold.
    expect(done.revision).toBeGreaterThan(answer.revision)
  } finally {
    vi.useRealTimers()
  }
})

it('answers a wait whose client already left at once, without holding it open', async () => {
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  const owner = 'cli-owner'
  const proc = fakeAgy()
  agy.queue = [proc]
  agy.args = []
  const { flowId } = startAntigravityChatSignIn(
    { agy: async () => ({ command: 'agy', env: {} }), signedIn: vi.fn() },
    owner,
    'changeAccount'
  )
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  const answered = vi.fn()
  void waitAntigravityChatSignIn(
    owner,
    flowId,
    readAntigravityChatSignInStatus(owner).revision,
    AbortSignal.abort()
  ).then(answered)
  await new Promise((resolve) => setImmediate(resolve))
  expect(answered).toHaveBeenCalledOnce()

  const stopping = cancelAntigravityChatSignIn(owner, flowId)
  proc.emit('close', null, 'SIGTERM')
  await stopping
})

it('publishes a cancelled sign-in once: a later revision of the same state reads as an account switch', async () => {
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  const owner = 'cli-owner'
  const proc = fakeAgy()
  agy.queue = [proc]
  agy.args = []
  const { flowId } = startAntigravityChatSignIn(
    { agy: async () => ({ command: 'agy', env: {} }), signedIn: vi.fn() },
    owner,
    'changeAccount'
  )
  await vi.waitFor(() => expect(agy.args).toHaveLength(1))
  const published: unknown[] = []
  const stop = subscribeAntigravityChatSignIn(() =>
    published.push(readAntigravityChatSignInStatus(owner).flow?.phase)
  )
  const stopping = cancelAntigravityChatSignIn(owner, flowId)
  proc.emit('close', null, 'SIGTERM')
  await stopping
  stop()

  expect(published).toEqual(['cancelled'])
})

it('tells the starting client when the flow expires, the same when it rejoins later', async () => {
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  vi.useFakeTimers()
  try {
    const owner = 'cli-owner'
    const proc = fakeAgy()
    agy.queue = [proc]
    const host = { agy: async () => ({ command: 'agy', env: {} }), signedIn: vi.fn() }
    const started = startAntigravityChatSignIn(host, owner, 'changeAccount')
    const expiresAt = started.status?.flow?.expiresAt ?? 0
    expect(expiresAt).toBeGreaterThan(Date.now())
    await vi.advanceTimersByTimeAsync(120_000)
    const rejoined = startAntigravityChatSignIn(host, owner, 'changeAccount')
    expect(rejoined.status?.flow?.expiresAt).toBe(expiresAt)

    await vi.advanceTimersByTimeAsync(expiresAt - Date.now() - 1)
    expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('starting')
    await vi.advanceTimersByTimeAsync(1)
    expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('expired')
    proc.emit('close', null, 'SIGTERM')
  } finally {
    vi.useRealTimers()
  }
})
