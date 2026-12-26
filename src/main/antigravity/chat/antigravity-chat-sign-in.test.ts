import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import {
  antigravitySignInHoldsNativeLogin,
  completeAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn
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
