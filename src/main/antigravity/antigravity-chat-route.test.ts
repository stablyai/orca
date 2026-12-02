import { tmpdir } from 'node:os'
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
import { forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from '../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

let credentialPresence: 'present' | 'absent' | 'locked' = 'absent'
let lastPresenceEnv: NodeJS.ProcessEnv | undefined
let refuseAuth = false
let listSessionsGate: PromiseWithResolvers<void> | null = null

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
    launch: (folder: string) => AcpHostBackendInput,
    _timeoutMs: number,
    _signal: AbortSignal | undefined,
    check: (connection: unknown, initialized: unknown, folder: string) => Promise<void>
  ) => {
    const folder = tmpdir()
    const env = resolveProviderChildEnv(launch(folder), {})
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
      if (refuseAuth || (!env.AGY_LLM_GATEWAY_URL && credentialPresence === 'absent')) {
        throw new AcpAuthRequiredError('Authentication required')
      }
      return { sessions: [] }
    }
    await check({ listSessions }, initialized, folder)
    return initialized
  }
}))

afterEach(() => {
  credentialPresence = 'absent'
  lastPresenceEnv = undefined
  refuseAuth = false
  listSessionsGate = null
  forgetAntigravityHostAcpChecks()
  noteAgyLoginChanged()
  antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  agentModelCatalogStore.clearAgentUnavailable('antigravity')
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
