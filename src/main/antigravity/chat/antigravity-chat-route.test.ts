import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentSessionSignInCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AcpHostBackendInput } from '../../acp/launch/acp-launch-contract'
import { AcpAuthRequiredError } from '../../acp/transport/acp-errors'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import {
  antigravityAgySignIn,
  lastAntigravityAgySignedOut,
  noteAgyLoginChanged
} from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import * as selection from '../accounts/agy-account-selection'
import * as accountHost from '../accounts/native-account-host'
import { AntigravityAccountService } from '../accounts/native-account-service'
import { credential, harness } from '../accounts/native-account-test-fixtures'
import { ANTIGRAVITY_LEGACY_TOKEN_FILE } from '../credentials/native-credential-slot'
import {
  antigravityProfileAppDataDir,
  antigravityProfileDir
} from '../profiles/antigravity-profile-paths'
import { prepareChatProfile } from '../profiles/antigravity-profile-session'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../acp/antigravity-acp-launch-spec'
import {
  forgetAntigravityHostAcpChecks,
  readyAntigravityHostAcpVersion
} from '../acp/antigravity-host-acp'
import {
  AgentSessionAcquisitionRefusal,
  launchPreparationFailure
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { providerStartupFailureFact } from '../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { connectorFailure } from '../../external-conversations/external-conversation-failure'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'

let credentialPresence: 'present' | 'absent' | 'locked' = 'absent'
let lastPresenceEnv: NodeJS.ProcessEnv | undefined
let refuseAuth = false
let wrapperAuthReady = false
let listSessionsGate: PromiseWithResolvers<void> | null = null
const tempHomes: string[] = []

vi.mock('../login/agy-credential-presence', () => ({
  agyCredentialPresence: async (_homePath: string, options?: { env?: NodeJS.ProcessEnv }) => {
    lastPresenceEnv = options?.env
    return credentialPresence
  }
}))

// agy 1.5.17 without a Google login: session/list answers only when AGY_LLM_GATEWAY_URL is set.
vi.mock('../acp/antigravity-acp-runtime-probe', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  initializeAntigravityAcp: async (
    launch: Pick<AcpHostBackendInput, 'env' | 'envToDelete'> & { args?: readonly string[] },
    _timeoutMs: number,
    _home: unknown,
    check: (connection: unknown, initialized: unknown, folder: string) => Promise<void>
  ) => {
    const folder = tmpdir()
    const env = resolveProviderChildEnv(launch, {})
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
      if (listSessionsGate) {
        await listSessionsGate.promise
      }
      const settingsText = env.HOME
        ? await readFile(
            join(env.HOME, '.gemini', 'antigravity-cli', 'settings.json'),
            'utf8'
          ).catch(() => null)
        : null
      const parsedSettings: unknown = settingsText ? JSON.parse(settingsText) : null
      const modelProvider =
        typeof parsedSettings === 'object' &&
        parsedSettings !== null &&
        'modelProvider' in parsedSettings
          ? parsedSettings.modelProvider
          : undefined
      const configText = env.HOME
        ? await readFile(join(env.HOME, '.gemini', 'config', 'config.json'), 'utf8').catch(
            () => null
          )
        : null
      const parsedConfig: unknown = configText ? JSON.parse(configText) : null
      const gateway =
        typeof parsedConfig === 'object' && parsedConfig !== null && 'gateway' in parsedConfig
          ? parsedConfig.gateway
          : undefined
      const configGateway = Boolean(
        typeof gateway === 'object' &&
        gateway !== null &&
        (!('enabled' in gateway) || gateway.enabled !== false) &&
        'url' in gateway &&
        gateway.url
      )
      const providerKeyReady = Boolean(modelProvider && env.GEMINI_API_KEY)
      const envAuthReady = Boolean(
        env.AGY_LLM_GATEWAY_URL ||
        providerKeyReady ||
        configGateway ||
        env.AGY_ADC_AUTH === '1' ||
        wrapperAuthReady ||
        launch.args?.includes('WRAPPER_SIGNED_IN')
      )
      if (refuseAuth || (!envAuthReady && credentialPresence === 'absent')) {
        throw new AcpAuthRequiredError('Authentication required')
      }
      return { sessions: [] }
    }
    await check({ listSessions }, initialized, folder)
    return initialized
  }
}))

afterEach(async () => {
  credentialPresence = 'absent'
  lastPresenceEnv = undefined
  refuseAuth = false
  wrapperAuthReady = false
  listSessionsGate = null
  forgetAntigravityHostAcpChecks()
  noteAgyLoginChanged()
  antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  agentModelCatalogStore.clearAgentUnavailable('antigravity')
  await Promise.all(tempHomes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const gatewayInput = (antigravityChatAuth: AntigravityChatAuthConfig): AcpHostBackendInput => ({
  command: process.execPath,
  homePath: tmpdir(),
  env: { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:1' },
  envToDelete: [],
  stateDirectory: tmpdir(),
  settings: { antigravityChatAuth },
  startsProgram: true
})

it('reports the saved login without probing the signed-out computer, including after rejection', async () => {
  using _enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
  const input = {
    ...gatewayInput({ method: 'oauth-personal' }),
    env: { HOME: tmpdir(), USERPROFILE: tmpdir(), AGY_ADC_AUTH: '0', AGY_LLM_GATEWAY_URL: '' }
  }
  const row = { id: 'a', email: null, updatedAt: 1 }
  try {
    selection.AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts: [row] })
    expect(await antigravityAgySignIn(input)).toBe('signedIn')
    const rejected = { ...row, signedOutAt: 2 }
    selection.AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts: [rejected] })
    expect(await antigravityAgySignIn(input)).toBe('signedOut')
    expect(lastPresenceEnv).toBeUndefined()
    expect(antigravityChatSignIn.get().value.auth).toBe('signedOut')
  } finally {
    selection.AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('keeps Cloud and gateway chats independent of an unreadable saved-account vault', async () => {
  using _enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
  using _unread = vi.spyOn(selection.AGY_HOST_SELECTION, 'current').mockReturnValue(null)
  using _locked = vi
    .spyOn(selection.AGY_HOST_SELECTION, 'atLaunch')
    .mockRejectedValue(new Error('vault locked'))
  for (const env of [
    { AGY_ADC_AUTH: '1', AGY_LLM_GATEWAY_URL: '' },
    { AGY_ADC_AUTH: '0', AGY_LLM_GATEWAY_URL: 'https://gateway.invalid' }
  ]) {
    await ANTIGRAVITY_LAUNCH_SPEC.launchAccount.atLaunch()
    const account = await ANTIGRAVITY_LAUNCH_SPEC.account.prepare(
      env,
      undefined,
      undefined,
      'chat',
      [],
      undefined
    )
    expect(account).toEqual({ foreign: true })
  }
})

it('keeps a System default wrapper on its own login', async () => {
  using _enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
  selection.AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const env = { HOME: tmpdir(), USERPROFILE: tmpdir(), AGY_ADC_AUTH: '0', AGY_LLM_GATEWAY_URL: '' }
  const prepared = await ANTIGRAVITY_LAUNCH_SPEC.account.prepare(
    env,
    undefined,
    undefined,
    'chat',
    [],
    {
      command: 'wrapper',
      prefixArgs: ['agy']
    }
  )
  expect(prepared).toEqual({ foreign: true })
})

it('refuses unverifiable saved-account launches separately from outdated agy', async () => {
  using _enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
  const account = { key: 'a', target: 'a' }
  await expect(prepareChatProfile(account)).rejects.toThrow(/could not check/i)
  const refusal: unknown = await prepareChatProfile(account, '1.5.15').catch((error) => error)
  const failure = providerStartupFailureFact(refusal)
  expect(failure).toMatchObject({
    kind: 'startFailed',
    refusal: {
      details: { agentInstallation: { agent: 'antigravity', installedVersion: '1.5.15' } }
    }
  })
  // A bot's chat app must not tell its people to send again into the same refusal.
  expect(connectorFailure(failure, 'antigravity').category).toBe('not_set_up')
})

it.skipIf(process.platform === 'win32')(
  'refuses a profile signed in as another account as notSignedIn for chat and Slack',
  async () => {
    using _enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
    const dir = await mkdtemp(join(tmpdir(), 'agy-mismatch-'))
    tempHomes.push(dir)
    const h = harness(credential('a'))
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    const service = new AntigravityAccountService(
      h.store,
      { ...h.backend, readForImport: h.backend.read },
      Date.now,
      undefined,
      () => true,
      dir
    )
    await service.prepareProfile(a)
    using _host = vi.spyOn(accountHost, 'getAntigravityAccountService').mockResolvedValue(service)
    const tokenPath = join(
      antigravityProfileAppDataDir(antigravityProfileDir(dir, a)),
      ANTIGRAVITY_LEGACY_TOKEN_FILE
    )
    await writeFile(tokenPath, credential('b'))
    const refusal: unknown = await prepareChatProfile({ key: a, target: a }, '1.6.2').catch(
      (e) => e
    )
    expect(refusal).toBeInstanceOf(AgentSessionAcquisitionRefusal)
    const failure = providerStartupFailureFact(refusal)
    expect(failure).toMatchObject({
      kind: 'notSignedIn',
      account: 'managed',
      detail: { audience: 'person' }
    })
    expect(failure.detail?.text).toMatch(/sign in again/i)
    expect(
      agentSessionFailureWords(failure, { agentName: 'Antigravity', surface: 'row' }).text
    ).toContain('Settings → Accounts → Antigravity')
    expect(connectorFailure(failure, 'antigravity').category).toBe('signed_out')
    expect(
      agentSessionSignInCommand('Antigravity', { account: failure.account, remote: true })
    ).toBeNull()
    await writeFile(tokenPath, 'not-json')
    const unreadable: unknown = await prepareChatProfile({ key: a, target: a }, '1.6.2').catch(
      (e) => e
    )
    expect(providerStartupFailureFact(launchPreparationFailure(unreadable))).toMatchObject({
      kind: 'launchPreparationFailed',
      detail: { text: expect.stringMatching(/could not be read safely/i) }
    })
  }
)

it('targets the chosen saved account for chat sign-in only when separate logins are on and it needs sign-in', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-signin-profile-'))
  tempHomes.push(dir)
  const h = harness(credential('a'))
  const a = (await h.service.addCurrentAccount()).activeAccountId!
  const shared = new AntigravityAccountService(h.store, h.backend, Date.now, undefined, () => true)
  expect(await shared.signInProfile('signIn')).toBeUndefined()

  const service = new AntigravityAccountService(
    h.store,
    h.backend,
    Date.now,
    undefined,
    () => true,
    dir
  )
  await service.selectAccount(a)
  expect((await service.signInProfile('signIn'))?.accountId).toBeUndefined()

  const vault = h.getVault()
  vault.accounts[0].profileOwnerMismatch = true
  await h.store.write(vault)
  expect((await service.signInProfile('signIn'))?.accountId).toBe(a)
  expect((await service.signInProfile('changeAccount'))?.accountId).toBeUndefined()
  expect((await service.signInProfile('signIn', 'explicit'))?.accountId).toBe('explicit')

  delete vault.accounts[0].profileOwnerMismatch
  vault.accounts[0].signedOutAt = vault.accounts[0].updatedAt
  await h.store.write(vault)
  expect((await service.signInProfile('signIn'))?.accountId).toBe(a)

  vault.selectedAccountId = null
  await h.store.write(vault)
  expect((await service.signInProfile('signIn'))?.accountId).toBeUndefined()
})

it('does not let a superseded command probe overwrite a newer command auth result', async () => {
  credentialPresence = 'present'
  const oldCmd: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    env: {},
    prefixArgs: ['OLD_CMD', '/bin/agy']
  }
  const newCmd: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    env: {},
    prefixArgs: ['WRAPPER_SIGNED_IN', '/bin/agy']
  }
  refuseAuth = true
  listSessionsGate = Promise.withResolvers<void>()
  const slowOld = antigravityAgySignIn(oldCmd)
  await vi.waitFor(() => expect(lastPresenceEnv).toBeDefined())

  // Switch to a new command whose probe succeeds immediately.
  refuseAuth = false
  const oldGate = listSessionsGate
  listSessionsGate = null
  expect(await antigravityAgySignIn(newCmd)).toBe('signedIn')

  // Finishing the slow old probe must not overwrite signedIn with signedOut or clobber B's version.
  oldGate.resolve()
  expect(await slowOld).toBe('unknown')
  expect(antigravityChatSignIn.get().value.auth).toBe('signedIn')
  expect(lastAntigravityAgySignedOut()).toBe(false)
  expect(readyAntigravityHostAcpVersion(newCmd)).toBe('1.5.17')
  expect(readyAntigravityHostAcpVersion()).toBe('1.5.17')

  // An auth failure from the superseded old command must not clear B's sign-in proof or cached version.
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(false, {
    command: oldCmd.command,
    prefixArgs: oldCmd.prefixArgs,
    antigravityChatAuth: { method: 'oauth-personal' },
    env: oldCmd.env,
    envToDelete: []
  })
  expect(readyAntigravityHostAcpVersion(newCmd)).toBe('1.5.17')
  expect(await antigravityAgySignIn(newCmd)).toBe('signedIn')

  // Switching to an uncached custom command with startsProgram=false clears the previous auth state and version.
  expect(readyAntigravityHostAcpVersion(newCmd)).toBe('1.5.17')
  credentialPresence = 'absent'
  const uncachedCustom: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    env: {},
    prefixArgs: ['OTHER_CMD', '/bin/agy'],
    startsProgram: false
  }
  const staleSnapshot = ANTIGRAVITY_LAUNCH_SPEC.captureAuthSnapshot?.({
    command: newCmd.command,
    prefixArgs: newCmd.prefixArgs,
    antigravityChatAuth: { method: 'oauth-personal' },
    env: newCmd.env,
    envToDelete: []
  })
  expect(await antigravityAgySignIn(uncachedCustom)).toBe('unknown')
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
  expect(readyAntigravityHostAcpVersion(uncachedCustom)).toBeNull()
  expect(readyAntigravityHostAcpVersion()).toBeNull()
  expect(lastAntigravityAgySignedOut()).toBe(false)

  // A stale sign-in observation from the previous command cannot overwrite the active command's auth state.
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    command: newCmd.command,
    prefixArgs: newCmd.prefixArgs,
    antigravityChatAuth: { method: 'oauth-personal' },
    env: newCmd.env,
    envToDelete: [],
    authSnapshot: staleSnapshot
  })
  expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
})

it('does not return a stale signedOut answer when a live session or login change supersedes an in-flight probe', async () => {
  credentialPresence = 'present'
  refuseAuth = true
  const withoutGateway = {
    ...gatewayInput({ method: 'oauth-personal' }),
    env: { ORCA_TEST_LAUNCH_ENV: '1' },
    envToDelete: ['SSH_CONNECTION']
  }

  listSessionsGate = Promise.withResolvers<void>()
  const probeDuringSession = antigravityAgySignIn(withoutGateway)
  await vi.waitFor(() => expect(lastPresenceEnv?.ORCA_TEST_LAUNCH_ENV).toBe('1'))
  expect(lastPresenceEnv?.SSH_CONNECTION).toBeUndefined()

  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    antigravityChatAuth: { method: 'oauth-personal' }
  })
  listSessionsGate.resolve()
  expect(await probeDuringSession).toBe('signedIn')
  expect(antigravityChatSignIn.get().value.auth).toBe('signedIn')

  forgetAntigravityHostAcpChecks()
  noteAgyLoginChanged()
  listSessionsGate = Promise.withResolvers<void>()
  const probeDuringSwitch = antigravityAgySignIn(withoutGateway)
  noteAgyLoginChanged()
  listSessionsGate.resolve()
  expect(await probeDuringSwitch).toBe('unknown')
})

it('keeps independent sign-in answers when the saved account list is unreadable', async () => {
  const { detectAntigravityChatAuth } = await import('./antigravity-chat-auth-detect')
  using _enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
  using _locked = vi
    .spyOn(selection.AGY_HOST_SELECTION, 'atLaunch')
    .mockRejectedValue(new Error('vault locked'))
  credentialPresence = 'present'
  const result = await detectAntigravityChatAuth({
    config: () => ({ method: 'oauth-personal' }),
    launchEnv: async () => ({
      HOME: tmpdir(),
      USERPROFILE: tmpdir(),
      GOOGLE_APPLICATION_CREDENTIALS: process.execPath,
      GOOGLE_CLOUD_PROJECT: 'fixture'
    }),
    apiKeyStatus: async () => ({ saved: true, inEnvironment: false }),
    agyGateway: async () => true
  })
  expect(result).toMatchObject({
    googleSignIn: { personal: false },
    apiKey: { available: true },
    adc: { available: true },
    gateway: { available: true }
  })
  expect(lastPresenceEnv).toBeUndefined()
})
