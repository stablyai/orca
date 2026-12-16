import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { registerManagedServerActions } from '../../../runtime/hosts/management/managed-server-actions-registry'
import {
  createManagedOrcadActions,
  reclaimManagedOrcadStaleLock,
  restartManagedOrcad,
  updateOfferedManagedOrcad,
  type ManagedOrcadActionOptions
} from './managed-orcad-actions'
import { requiredString } from './orcad-runtime-lifecycle-handlers'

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
        offer?: { sshTargetId?: unknown; sshTargetGeneration?: unknown; bundledVersion?: unknown }
        pastLiveTerminals?: { incumbentVersion?: unknown; uncounted?: unknown }
      }
    ) => {
      const selector = requiredString(args?.selector, 'Server')
      if (args?.offer !== undefined) {
        const generation = args.offer?.sshTargetGeneration
        if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
          throw new Error('Check for updates again before updating this server.')
        }
        return updateOfferedManagedOrcad(options, selector, {
          sshTargetId: requiredString(args.offer?.sshTargetId, 'SSH target'),
          sshTargetGeneration: generation,
          bundledVersion: requiredString(args.offer?.bundledVersion, 'Offered version')
        })
      }
      const incumbentVersion = args?.pastLiveTerminals?.incumbentVersion
      const pastLiveTerminals =
        args?.pastLiveTerminals &&
        (typeof incumbentVersion === 'string' || incumbentVersion === null)
          ? {
              incumbentVersion,
              ...(args.pastLiveTerminals.uncounted === true ? { uncounted: true as const } : {})
            }
          : undefined
      return actions.update(selector, args?.force === true, pastLiveTerminals)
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
