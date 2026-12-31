import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { text } from 'node:stream/consumers'
import { afterEach, expect, it, vi } from 'vitest'
import {
  completeAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn
} from './antigravity-chat-sign-in'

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

it.each([
  ['  1. Personal', '1', '1\n'],
  ['  1. Personal\n  2. Team', '2', ''],
  ['  1. Personal\n  2. Team', '1', '']
])(
  'answers only a sole matching plan in a split prompt (%s, 1-%s)',
  async (menu, count, answer) => {
    const proc = fakeAgy()
    agy.queue = [proc]
    const owner = 'plan-owner'
    const { flowId } = startAntigravityChatSignIn(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: () => {} },
      owner
    )
    await vi.waitFor(() => expect(agy.queue).toHaveLength(0))
    proc.stdout.write(`${LINK}\n`)
    await completeAntigravityChatSignIn(owner, flowId, 'cd-one')
    proc.stdout.write(`Select a plan for test@example.invalid:\n${menu}\nEnter plan number (1-`)
    proc.stdout.write(count)
    const early = proc.stdin.writableEnded
    proc.stdout.write(', or q to cancel): ')
    proc.emit('close', answer ? 0 : 1, null)
    await vi.waitFor(() =>
      expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe(
        answer ? 'signedIn' : 'failed'
      )
    )
    expect(early).toBe(false)
    expect(proc.stdin.writableEnded).toBe(true)
    expect(await text(proc.stdin)).toBe(`cd-one\n${answer}`)
  }
)

it('stops a waiting agy on shutdown, blocks late launches, and lets a committing save finish', async () => {
  vi.resetModules()
  try {
    const shutdown1 = await import('../../host/host-shutdown-state')
    const agy1 = await import('./antigravity-chat-sign-in')
    const waitingProc = fakeAgy()
    agy.queue = [waitingProc]
    const waitingSignedIn = vi.fn()
    const beforeWaiting = agy.args.length
    agy1.startAntigravityChatSignIn(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: waitingSignedIn },
      'shutdown-wait'
    )
    await vi.waitFor(() => expect(agy.args).toHaveLength(beforeWaiting + 1))
    waitingProc.stdout.write(`${LINK}\n`)
    await vi.waitFor(() =>
      expect(agy1.readAntigravityChatSignInStatus('shutdown-wait').flow?.phase).toBe('waiting')
    )
    shutdown1.markHostShuttingDown()
    expect(agy1.readAntigravityChatSignInStatus('shutdown-wait').flow?.phase).toBe('cancelled')
    expect(waitingProc.kill).toHaveBeenCalledWith('SIGTERM')
    waitingProc.emit('close', null, 'SIGTERM')
    await agy1.antigravitySignInReleased()
    expect(waitingSignedIn).not.toHaveBeenCalled()

    const beforeLate = agy.args.length
    agy1.startAntigravityChatSignIn(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: waitingSignedIn },
      'shutdown-late'
    )
    await agy1.antigravitySignInReleased()
    expect(agy.args).toHaveLength(beforeLate)
    expect(agy1.readAntigravityChatSignInStatus('shutdown-late').flow?.phase).toBe('cancelled')

    vi.resetModules()
    const shutdown2 = await import('../../host/host-shutdown-state')
    const agy2 = await import('./antigravity-chat-sign-in')
    const savingProc = fakeAgy()
    agy.queue = [savingProc]
    const saveStarted = Promise.withResolvers<void>()
    const saveGate = Promise.withResolvers<void>()
    let saved = false
    const beforeSaving = agy.args.length
    agy2.startAntigravityChatSignIn(
      {
        agy: async () => ({ command: 'agy', env: {} }),
        signedIn: async () => {
          saveStarted.resolve()
          await saveGate.promise
          saved = true
        }
      },
      'shutdown-save'
    )
    await vi.waitFor(() => expect(agy.args).toHaveLength(beforeSaving + 1))
    savingProc.emit('close', 0, null)
    await saveStarted.promise

    shutdown2.markHostShuttingDown()
    expect(agy2.readAntigravityChatSignInStatus('shutdown-save').flow?.phase).toBe('signedIn')
    let settled = false
    const wait = shutdown2.settlePendingSignIns().then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    saveGate.resolve()
    await wait
    expect(saved).toBe(true)
    expect(agy2.readAntigravityChatSignInStatus('shutdown-save').flow?.phase).toBe('signedIn')
  } finally {
    vi.resetModules()
  }
})
