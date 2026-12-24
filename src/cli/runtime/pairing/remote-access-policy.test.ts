import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { setRemoteAccessDisabledByPolicy } from '../../../shared/remote-runtime/remote-access-policy'
import type { OrcaManagedPolicyLoadState } from '../../../shared/orca-profiles/orca-managed-policy'
import type * as PolicyReader from '../../../main/orca-profiles/managed-policy/managed-policy-reader'

const osPolicy = vi.hoisted((): { state: OrcaManagedPolicyLoadState } => ({
  state: { status: 'none' }
}))
// The OS location is this machine's real one, so only that read is replaced.
vi.mock('../../../main/orca-profiles/managed-policy/managed-policy-reader', async (load) => {
  const actual = await load<typeof PolicyReader>()
  return {
    ...actual,
    loadManagedPolicy: async (options?: Parameters<typeof actual.loadManagedPolicy>[0]) =>
      options?.packaged ? osPolicy.state : await actual.loadManagedPolicy(options)
  }
})

const pairingCode = encodePairingOffer({
  v: 2,
  endpoint: 'ws://127.0.0.1:9',
  publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
  deviceToken: 'token'
})
const restricted: OrcaManagedPolicyLoadState = {
  status: 'active',
  policy: {
    requireSignIn: false,
    offlineGraceHours: 72,
    disableRemoteAccess: true,
    source: 'linux-etc'
  }
}

// Fresh each time: the policy is read once per process.
async function resolvePasted() {
  const { resolveRemoteConnection } = await import('./runtime-remote-pairing.js')
  return await resolveRemoteConnection('/unused', pairingCode, null)
}

beforeEach(() => {
  vi.resetModules()
  osPolicy.state = { status: 'none' }
})

afterEach(() => {
  vi.unstubAllEnvs()
  setRemoteAccessDisabledByPolicy(false)
})

it('dials a pasted link on an unmanaged machine', async () => {
  await expect(resolvePasted()).resolves.toMatchObject({ endpoint: 'ws://127.0.0.1:9' })
})

it('refuses a pasted link under the policy, which the development override cannot lift', async () => {
  osPolicy.state = restricted
  vi.stubEnv('ORCA_MANAGED_POLICY_JSON', '{"disableRemoteAccess":false}')
  await expect(resolvePasted()).rejects.toMatchObject({
    code: 'remote_access_disabled',
    message: 'Remote access is disabled by your administrator.'
  })
})

it('obeys the desktop policy from a terminal inside its WSL host', async () => {
  vi.stubEnv('ORCA_DESKTOP_REMOTE_ACCESS_DISABLED', '1')
  await expect(resolvePasted()).rejects.toMatchObject({ code: 'remote_access_disabled' })
})

it('refuses a pasted link when the policy cannot be read', async () => {
  osPolicy.state = { status: 'invalid', source: 'linux-etc', error: 'corrupt' }
  await expect(resolvePasted()).rejects.toMatchObject({ code: 'remote_access_disabled' })
})
