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
