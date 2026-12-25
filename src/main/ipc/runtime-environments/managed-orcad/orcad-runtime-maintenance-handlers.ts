import { ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { readOrcadUpdateConsent } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { registerManagedServerActions } from '../../../runtime/hosts/management/managed-server-actions-registry'
import {
  applyManagedOrcadUpdate,
  createManagedOrcadActions,
  reclaimManagedOrcadStaleLock,
  restartManagedOrcad,
  type ManagedOrcadActionOptions
} from './managed-orcad-actions'
import { requiredString } from './orcad-runtime-lifecycle-handlers'

const updateOfferSchema = lazyZodSchema(() =>
  z.object({
    offerId: z.string().min(1),
    sshTargetId: z.string().min(1),
    sshTargetGeneration: z.number().int().nonnegative(),
    pairingRevision: z.number().int().nonnegative(),
    disconnectRevision: z.string().min(1),
    incumbentVersion: z.string().nullable(),
    repairVersion: z.string().min(1).optional()
  })
)

export function registerOrcadRuntimeMaintenanceHandlers(
  options: ManagedOrcadActionOptions,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const actions = createManagedOrcadActions(options)
  // CLI runtime RPC uses these same managedServer actions.
  registerManagedServerActions(actions)
  ipc.handle(
    'runtimeEnvironments:updateOrcad',
    async (
      _event,
      args: {
        selector: string
        force?: boolean
        pastLiveTerminals?: unknown
        offer?: unknown
      }
    ) => {
      if (args?.offer !== undefined) {
        return applyManagedOrcadUpdate(options, {
          selector: requiredString(args.selector, 'Server'),
          pastLiveTerminals: readOrcadUpdateConsent(args.pastLiveTerminals),
          offer: updateOfferSchema.parse(args.offer)
        })
      }
      return actions.update(
        requiredString(args?.selector, 'Server'),
        args?.force === true,
        readOrcadUpdateConsent(args?.pastLiveTerminals)
      )
    }
  )
  ipc.handle('runtimeEnvironments:rollbackOrcad', async (_event, args: { selector: string }) =>
    actions.rollback(requiredString(args?.selector, 'Server'))
  )
  ipc.handle(
    'runtimeEnvironments:recoverOrcad',
    async (_event, args: { selector: string; acceptChangedState?: boolean }) =>
      actions.recover(requiredString(args?.selector, 'Server'), args?.acceptChangedState === true)
  )
  ipc.handle('runtimeEnvironments:restartOrcad', async (_event, args: { selector: string }) =>
    restartManagedOrcad(options, requiredString(args?.selector, 'Server'))
  )
  ipc.handle(
    'runtimeEnvironments:reclaimOrcadStaleLock',
    async (_event, args: { selector: string; yes?: boolean; expectNonce?: string }) =>
      reclaimManagedOrcadStaleLock(
        options,
        requiredString(args?.selector, 'Server'),
        // A confirmation without the checked record's nonce could clear a lock written since.
        args?.yes === true
          ? { yes: true, expectNonce: requiredString(args.expectNonce, 'The checked lock') }
          : { yes: false }
      )
  )
  ipc.handle('runtimeEnvironments:stopOrcad', async (_event, args: { selector: string }) =>
    actions.stop(requiredString(args?.selector, 'Server'))
  )
  ipc.handle('runtimeEnvironments:cancelOrcadStop', async (_event, args: { selector: string }) =>
    actions.cancelStop(requiredString(args?.selector, 'Server'))
  )
  ipc.handle('runtimeEnvironments:forgetOrcad', async (_event, args: { selector: string }) =>
    actions.forget(requiredString(args?.selector, 'Server'))
  )
}
