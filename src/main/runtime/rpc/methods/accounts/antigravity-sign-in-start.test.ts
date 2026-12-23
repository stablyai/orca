// An Add's Start runs one at a time behind the one saving agy's login, so a client gone by its turn,
// or one the host's gcloud mode refuses by then, must get neither a save nor a flow it can never follow.
import { afterEach, expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { credential, harness } from '../../../../antigravity/native-account-test-fixtures'
import type { AntigravityAccountService } from '../../../../antigravity/native-account-service'
import { antigravityChatSignIn } from '../../../../antigravity/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../../../antigravity/antigravity-chat-sign-in'
import { ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

const agy = vi.hoisted((): { service?: AntigravityAccountService } => ({}))
// The computer's shell environment agy launches with.
const launch = vi.hoisted((): { env: Record<string, string> } => ({ env: {} }))
vi.mock('../../../../antigravity/native-account-host', async (original) => ({
  ...(await original<object>()),
  getAntigravityAccountService: async () => agy.service
}))
vi.mock('../../../agent-session/launch/structured-agent-launch-support', async (original) => ({
  ...(await original<object>()),
  resolveHostStructuredAgentLaunchEnvironment: async () => launch.env
}))
vi.mock('./agy-sign-in-host', () => ({
  createAgySignInHost: () => ({
    agy: async () => {
      throw new Error('agy must not start')
    },
    signedIn: () => {}
  })
}))
const { ANTIGRAVITY_ACCOUNT_METHODS } = await import('./antigravity-accounts')

const TOO_LONG = 'Antigravity sign-in took too long to start. Try again.'

afterEach(async () => {
  vi.useRealTimers()
  launch.env = {}
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  antigravityChatSignIn.set({ auth: 'unknown', flow: null })
})

/** An Add as a client sends it, and its handler's answer. */
function startAdd(ctx: Partial<RpcContext> = {}) {
  const start = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityChatSignInStart'
  )!
  if ('stream' in start) {
    throw new Error('sign-in start streams')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sign-in host reads only settings from the runtime store before agy would start.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) })
  } as unknown as RpcContext['runtime']
  return start.handler(
    { intent: 'changeAccount' },
    { runtime, caller: { kind: 'local-cli' }, ...ctx }
  )
}

const leaves = [
  {
    client: 'left',
    leave: (left: AbortController) => left.abort(),
    refusal: { name: 'AbortError' }
  },
  {
    client: 'stopped waiting',
    leave: () => vi.setSystemTime(Date.now() + ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS),
    refusal: { message: TOO_LONG }
  }
]

it.each(leaves)(
  'saves nothing for a Start whose client $client while it waited its turn',
  async ({ leave, refusal }) => {
    agy.service = harness(credential('a')).service
    vi.useFakeTimers({ toFake: ['Date'] })
    let saveFails = (): void => {}
    const save = vi
      .spyOn(agy.service, 'addCurrentAccount')
      .mockImplementationOnce(
        () => new Promise((_, reject) => (saveFails = () => reject(new Error('Keychain locked.'))))
      )
    const first = startAdd()
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
    // Another client's Start queues behind that save, and its client leaves (Ctrl+C) or times out
    // before its turn.
    const left = new AbortController()
    const second = startAdd({
      caller: { kind: 'paired-device', deviceId: 'phone' },
      signal: left.signal
    })
    leave(left)
    saveFails()

    await expect(first).rejects.toThrow('Keychain locked.')
    await expect(second).rejects.toMatchObject(refusal)
    expect(save).toHaveBeenCalledOnce()
    expect(antigravityChatSignIn.get().value.flow).toBeNull()
  }
)

it.each(leaves)(
  'saves nothing for a Start whose client $client while the saved accounts were read',
  async ({ leave, refusal }) => {
    agy.service = harness(credential('a')).service
    vi.useFakeTimers({ toFake: ['Date'] })
    const left = new AbortController()
    const list = agy.service.listAccounts.bind(agy.service)
    vi.spyOn(agy.service, 'listAccounts').mockImplementationOnce(async () => {
      const held = await list()
      leave(left)
      return held
    })
    const save = vi.spyOn(agy.service, 'addCurrentAccount')

    await expect(startAdd({ signal: left.signal })).rejects.toMatchObject(refusal)
    expect(save).not.toHaveBeenCalled()
    expect(antigravityChatSignIn.get().value.flow).toBeNull()
  }
)

it('saves nothing for an Add whose turn comes after the host turned gcloud on', async () => {
  agy.service = harness(credential('a')).service
  let saveFails = (): void => {}
  const save = vi
    .spyOn(agy.service, 'addCurrentAccount')
    .mockImplementationOnce(
      () => new Promise((_, reject) => (saveFails = () => reject(new Error('Keychain locked.'))))
    )
  const first = startAdd()
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
  // Another client's Start is taken while gcloud is off and queues behind that save; the host turns
  // gcloud on before its turn.
  const second = startAdd({ caller: { kind: 'paired-device', deviceId: 'phone' } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  launch.env = { AGY_ADC_AUTH: '1' }
  saveFails()

  await expect(first).rejects.toThrow('Keychain locked.')
  await expect(second).rejects.toThrow(
    'This host uses gcloud. Unset AGY_ADC_AUTH to add a Google account.'
  )
  expect(save).toHaveBeenCalledOnce()
  expect(antigravityChatSignIn.get().value.flow).toBeNull()
})

it('starts no sign-in for a client that stopped waiting while agy’s login was saved', async () => {
  agy.service = harness(credential('a')).service
  const save = agy.service.addCurrentAccount.bind(agy.service)
  vi.spyOn(agy.service, 'addCurrentAccount').mockImplementationOnce(async (options) => {
    // The computer's keychain dialog is answered after the client's own timeout.
    vi.setSystemTime(Date.now() + ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS)
    return save(options)
  })
  vi.useFakeTimers({ toFake: ['Date'] })

  await expect(startAdd()).rejects.toThrow(TOO_LONG)
  expect(antigravityChatSignIn.get().value.flow).toBeNull()
})
