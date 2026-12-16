import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AcpHostBackendInput } from '../acp/launch/acp-launch-contract'
import { AcpAuthRequiredError } from '../acp/transport/acp-errors'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import {
  antigravityAgySignIn,
  lastAntigravityAgySignedOut,
  noteAgyLoginChanged
} from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import {
  forgetAntigravityHostAcpChecks,
  readyAntigravityHostAcpVersion
} from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from '../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

let credentialPresence: 'present' | 'absent' | 'locked' = 'absent'
let lastPresenceEnv: NodeJS.ProcessEnv | undefined
let refuseAuth = false
let transientAuthRefusals = 0
let listSessionsCalls = 0
let wrapperAuthReady = false
let listSessionsGate: PromiseWithResolvers<void> | null = null
const tempHomes: string[] = []

vi.mock('./agy-credential-presence', () => ({
  agyCredentialPresence: async (_homePath: string, options?: { env?: NodeJS.ProcessEnv }) => {
    lastPresenceEnv = options?.env
    return credentialPresence
  }
}))

// agy 1.5.17 without a Google login: session/list answers only when AGY_LLM_GATEWAY_URL is set.
vi.mock('./antigravity-acp-runtime-probe', async (importOriginal) => ({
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
      listSessionsCalls += 1
      if (listSessionsGate) {
        await listSessionsGate.promise
      }
      if (transientAuthRefusals > 0) {
        transientAuthRefusals -= 1
        throw new AcpAuthRequiredError('Authentication required')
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
  transientAuthRefusals = 0
  listSessionsCalls = 0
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

it('reads agy as signed in through a gateway without a Google login', async () => {
  expect(await antigravityAgySignIn(gatewayInput({ method: 'oauth-personal' }))).toBe('signedIn')
  const withoutGateway = { ...gatewayInput({ method: 'oauth-personal' }), env: {} }
  expect(await antigravityAgySignIn(withoutGateway)).toBe('signedOut')
  // Enterprise chats run on Orca's home, which drops the gateway, so they still need the login.
  const enterprise = gatewayInput({
    method: 'oauth-business',
    gcpProject: 'project',
    gcpLocation: 'global'
  })
  expect(await antigravityAgySignIn(enterprise)).toBe('signedOut')
})

it('recovers stale signedOut/failed auth and catalog state once a Google-login session succeeds', async () => {
  const withoutGateway = { ...gatewayInput({ method: 'oauth-personal' }), env: {} }
  expect(await antigravityAgySignIn(withoutGateway)).toBe('signedOut')
  antigravityChatSignIn.set({
    auth: 'signedOut',
    flow: { flowId: 'f1', owner: 'local', intent: 'signIn', phase: 'failed', error: 'bad' }
  })
  agentModelCatalogStore.probeFailed(
    'antigravity-stale-fp',
    'antigravity',
    new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
  )
  const before = antigravityChatSignIn.get()

  // Non-Google launches (API key) do not vouch for agy's Google login.
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    antigravityChatAuth: { method: 'gemini-api-key' }
  })
  expect(antigravityChatSignIn.get().value.auth).toBe('signedOut')
  expect(lastAntigravityAgySignedOut()).toBe(true)

  // A Google-login session succeeding clears stale signed-out state, failed flow, and catalog refusal.
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    antigravityChatAuth: { method: 'oauth-personal' }
  })
  const after = antigravityChatSignIn.get()
  expect(after.revision).toBeGreaterThan(before.revision)
  expect(after.value).toEqual({ auth: 'signedIn', flow: null })
  expect(lastAntigravityAgySignedOut()).toBe(false)
  expect(agentModelCatalogStore.failure('antigravity-stale-fp')).toBeNull()
  // An immediate background recheck honors the live-session proof instead of flipping back to signedOut.
  expect(await antigravityAgySignIn(withoutGateway)).toBe('signedIn')

  // A subsequent notSignedIn open failure expires the live-session proof so real logouts re-read.
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(false, {
    antigravityChatAuth: { method: 'oauth-personal' }
  })
  expect(await antigravityAgySignIn(withoutGateway)).toBe('signedOut')
})

it('forgets cached host-probe ready answers after a notSignedIn failure while credentials stay on disk', async () => {
  credentialPresence = 'present'
  const withoutGateway = { ...gatewayInput({ method: 'oauth-personal' }), env: {} }
  expect(await antigravityAgySignIn(withoutGateway)).toBe('signedIn')

  // Session fails with notSignedIn after credentials were revoked on disk.
  refuseAuth = true
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(false, {
    antigravityChatAuth: { method: 'oauth-personal' }
  })
  expect(await antigravityAgySignIn(withoutGateway)).toBe('signedOut')
})

it('scopes live-session sign-in proof to the auth method and gateway context that succeeded', async () => {
  const personalGateway = gatewayInput({ method: 'oauth-personal' })
  const personalNoGateway = { ...personalGateway, env: {} }
  const enterprise = gatewayInput({
    method: 'oauth-business',
    gcpProject: 'project',
    gcpLocation: 'global'
  })

  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    antigravityChatAuth: { method: 'oauth-personal' },
    env: personalGateway.env,
    envToDelete: []
  })
  expect(await antigravityAgySignIn(personalGateway)).toBe('signedIn')
  expect(await antigravityAgySignIn(personalNoGateway)).toBe('signedOut')
  expect(await antigravityAgySignIn(enterprise)).toBe('signedOut')

  // Scopes live-session proof to the resolved command and wrapper prefixArgs.
  const wrapped = {
    ...personalNoGateway,
    command: process.execPath,
    prefixArgs: ['A=1', '/bin/agy']
  }
  const otherWrapped = { ...wrapped, prefixArgs: ['A=2', '/bin/agy'] }
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    command: wrapped.command,
    prefixArgs: wrapped.prefixArgs,
    antigravityChatAuth: { method: 'oauth-personal' },
    env: wrapped.env,
    envToDelete: []
  })
  expect(await antigravityAgySignIn(wrapped)).toBe('signedIn')
  expect(await antigravityAgySignIn(otherWrapped)).toBe('signedOut')
  expect(await antigravityAgySignIn(personalNoGateway)).toBe('signedOut')
})

it('probes wrapped and standalone custom command overrides when host credentials are absent while keeping locked-keyring guard', async () => {
  const wrappedInput: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    env: {},
    prefixArgs: ['WRAPPER_SIGNED_IN', '/bin/agy']
  }
  credentialPresence = 'locked'
  expect(await antigravityAgySignIn(wrappedInput)).toBe('unknown')

  credentialPresence = 'absent'
  expect(await antigravityAgySignIn({ ...wrappedInput, startsProgram: false })).toBe('unknown')
  expect(await antigravityAgySignIn(wrappedInput)).toBe('signedIn')

  // Standalone wrapper script override (no prefixArgs) also probes sessions directly.
  forgetAntigravityHostAcpChecks()
  noteAgyLoginChanged()
  wrapperAuthReady = true
  const standaloneOverride: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    env: {},
    settings: {
      antigravityChatAuth: { method: 'oauth-personal' },
      agentCmdOverrides: { antigravity: process.execPath }
    }
  }
  expect(await antigravityAgySignIn({ ...standaloneOverride, startsProgram: false })).toBe(
    'unknown'
  )
  expect(await antigravityAgySignIn(standaloneOverride)).toBe('signedIn')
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

it('reads agy as signed in when settings.json uses a custom modelProvider with GEMINI_API_KEY and GOOGLE_GEMINI_BASE_URL', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-agy-route-home-'))
  tempHomes.push(home)
  await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
  await writeFile(
    join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    JSON.stringify({ modelProvider: 'gemini' })
  )

  const missingKey: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    homePath: home,
    env: { HOME: home, USERPROFILE: home, GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:3425' }
  }
  expect(await antigravityAgySignIn(missingKey)).toBe('signedOut')

  // Adding GEMINI_API_KEY on the same home invalidates the cached signedOut probe and succeeds.
  const withGatewayKey: AcpHostBackendInput = {
    ...missingKey,
    env: {
      HOME: home,
      USERPROFILE: home,
      GEMINI_API_KEY: 'custom-gateway-key',
      GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:3425'
    }
  }
  expect(await antigravityAgySignIn(withGatewayKey)).toBe('signedIn')
})

it('invalidates a cached signedOut probe immediately when settings.json changes to a working provider', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-agy-route-edit-'))
  tempHomes.push(home)
  const settingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json')
  await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
  await writeFile(settingsPath, JSON.stringify({ auth: { type: 'gateway' } }))

  const input: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    homePath: home,
    env: { HOME: home, USERPROFILE: home, GEMINI_API_KEY: 'custom-gateway-key' }
  }
  expect(await antigravityAgySignIn(input)).toBe('signedOut')

  await writeFile(settingsPath, JSON.stringify({ modelProvider: 'gemini' }))
  expect(await antigravityAgySignIn(input)).toBe('signedIn')
})

it('reads agy as signed in when ~/.gemini/config/config.json configures a gateway and invalidates live proof when disabled', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-agy-route-config-'))
  tempHomes.push(home)
  const configPath = join(home, '.gemini', 'config', 'config.json')
  await mkdir(join(home, '.gemini', 'config'), { recursive: true })
  await writeFile(configPath, JSON.stringify({ gateway: { url: 'http://127.0.0.1:4000' } }))
  const input: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    homePath: home,
    env: { HOME: home, USERPROFILE: home }
  }
  expect(await antigravityAgySignIn(input)).toBe('signedIn')
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    antigravityChatAuth: { method: 'oauth-personal' },
    env: input.env,
    envToDelete: []
  })
  expect(await antigravityAgySignIn(input)).toBe('signedIn')

  // A listing whose snapshot was captured before disabling config.json cannot vouch for the disabled config.
  const preDisableSnapshot = ANTIGRAVITY_LAUNCH_SPEC.captureAuthSnapshot?.({
    antigravityChatAuth: { method: 'oauth-personal' },
    env: input.env,
    envToDelete: []
  })
  await preDisableSnapshot
  await writeFile(
    configPath,
    JSON.stringify({ gateway: { enabled: false, url: 'http://127.0.0.1:4000' } })
  )
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    antigravityChatAuth: { method: 'oauth-personal' },
    env: input.env,
    envToDelete: [],
    authSnapshot: preDisableSnapshot
  })
  expect(await antigravityAgySignIn(input)).toBe('signedOut')

  // Personal ~/.gemini listings must not credit Enterprise (oauth-business) as signed in.
  const enterprise = gatewayInput({
    method: 'oauth-business',
    gcpProject: 'project',
    gcpLocation: 'global'
  })
  ANTIGRAVITY_LAUNCH_SPEC.onAuthObserved?.(true, {
    antigravityChatAuth: enterprise.settings.antigravityChatAuth,
    env: input.env,
    envToDelete: []
  })
  expect(await antigravityAgySignIn(enterprise)).toBe('signedOut')
})

it('reads agy as signed in through AGY_ADC_AUTH without a Google login', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-agy-route-adc-'))
  tempHomes.push(home)
  const adcInput: AcpHostBackendInput = {
    ...gatewayInput({ method: 'oauth-personal' }),
    homePath: home,
    env: { HOME: home, USERPROFILE: home, AGY_ADC_AUTH: '1' }
  }
  expect(await antigravityAgySignIn(adcInput)).toBe('signedIn')
})

it('retries a transient -32000 session/list refusal while agy finishes loading keyring auth on startup', async () => {
  credentialPresence = 'present'
  transientAuthRefusals = 1
  const withoutGateway = { ...gatewayInput({ method: 'oauth-personal' }), env: {} }

  expect(await antigravityAgySignIn(withoutGateway)).toBe('signedIn')
  expect(listSessionsCalls).toBe(2)
  expect(antigravityChatSignIn.get().value.auth).toBe('signedIn')
})
