import { expect, it, vi } from 'vitest'
import type { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import type * as MovedAutomations from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-migration-moved-automations'
import { ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { restoreManagedHostLegacyMigrationState } from './managed-orcad-migration-recovery'

const requested = vi.hoisted((): string[] => [])

vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', () => ({
  getOrcadSshDeployment: () => ({ sshTargetId: 'box' }),
  getPreferredPairingOffer: () => ({
    v: 2,
    endpoint: 'ws://127.0.0.1:6768',
    deviceToken: 'token',
    publicKeyB64: Buffer.alloc(32, 7).toString('base64')
  })
}))
vi.mock(
  '../../../persistence/migrating-orcad-catalog/cutover-journals/orcad-migration-cutover-journal',
  () => ({
    hasPendingInitialOrcadMigrationForTarget: () => false,
    hasPendingMovedOrcadAutomationsForTarget: () => true
  })
)
vi.mock(
  '../../../persistence/migrating-orcad-catalog/retained-source/orcad-migration-moved-automations',
  async (original) => ({
    ...(await original<typeof MovedAutomations>()),
    enableMovedOrcadAutomationsForTarget: async (
      ...[, , enable]: Parameters<typeof MovedAutomations.enableMovedOrcadAutomationsForTarget>
    ) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the enable reads only these members.
      (await enable({ id: 'nightly', updatedAt: 1, dtstart: 1 } as never)) ? [] : ['nightly']
  })
)
vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    ...[, method, , , , validateStatus]: Parameters<typeof sendRemoteRuntimeRequestOnSocket>
  ) => {
    const _meta = { runtimeId: 'started-server' }
    const capabilities = [ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these members.
    validateStatus?.({ id: 'status', ok: true, result: { capabilities }, _meta } as never)
    requested.push(method)
    return { id: method, ok: true, result: { automation: { updatedAt: 1 } }, _meta }
  }
}))

it('turns moved automations on at a server it just started, whose id is not saved yet', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recovery reads only these members.
  const environment = { id: 'env', runtimeId: 'stopped-server' } as never
  restoreManagedHostLegacyMigrationState('/data', environment, {
    state: 'started',
    boundPort: null
  })
  await vi.waitFor(() => expect(requested).toEqual(['automation.show', 'automation.update']))
})
