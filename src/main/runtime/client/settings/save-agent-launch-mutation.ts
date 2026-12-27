import { InvalidArgumentError } from '../../rpc/rpc-argument-errors'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { changesOptedInPermission } from '../../../persistence/applying-settings/worker-permission-update'
import {
  writesPermissions,
  permissionSnapshot
} from '../../../persistence/loading-store/profile-preferences/worker-permission-commit-state'
import { haveSameDisabledTuiAgents } from '#shared/agent-launch/catalog/tui-agent-selection'
import { hermesLaunchNeedsPlugin } from '../../../hermes/hermes-arguments-profile'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings,
  type AgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '#shared/agent-launch/choices/agent-launch-settings'
import { agentLaunchSettingsRollbackUpdates } from '../../terminal/launch/agent-launch-settings-rollback'
import type { SettingsStore } from './runtime-client-settings-hook-reconcile'

export async function saveAgentLaunchMutation(
  store: SettingsStore | null,
  mutation: AgentLaunchSettingsMutation,
  desktop: boolean
) {
  if (!store?.getSettings || !store.updateSettings) {
    throw new Error('runtime_unavailable')
  }
  const applySettings = store.updateSettings.bind(store)
  const state = store.workerPermissions
  const ticket =
    mutation.type === 'command' || mutation.type === 'availability' || mutation.type === 'default'
      ? undefined
      : state?.gate.begin('agent' in mutation && mutation.agent ? new Set([mutation.agent]) : 'all')
  let masked = false
  let committed
  try {
    if (ticket?.ready) {
      await ticket.ready
    }
    committed = await store.runDurableMutation<
      | InvalidArgumentError
      | {
          changed: Partial<GlobalSettings>
          settings: AgentLaunchSettings
          reconcileHooks: boolean
          reconcileHermesHooks: boolean
        }
    >(() => {
      const before = store.getSettings()
      let updates
      try {
        updates = agentLaunchSettingsMutationUpdates(before, mutation, process.platform)
      } catch (error) {
        return {
          value: new InvalidArgumentError(
            error instanceof Error ? error.message : 'Invalid agent settings'
          ),
          persist: false
        }
      }
      if (!desktop && changesOptedInPermission(before, state?.committed, updates, true)) {
        return {
          value: new InvalidArgumentError('Change agent permissions from the Orca desktop app.'),
          persist: false
        }
      }
      const permissionWrite = writesPermissions(updates)
      if (state && permissionWrite) {
        masked = true
        state.inFlightPermissionMask = state.committed ?? permissionSnapshot(before)
      }
      applySettings(updates, { notifyListeners: false })
      if (state && masked) {
        state.inFlightPermissionMask = undefined
      }
      const applied = store.getSettings()
      if (state && masked) {
        state.inFlightPermissionMask = state.committed ?? permissionSnapshot(before)
      }
      const keys = new Set(Object.keys(updates))
      if (keys.has('agentPermissionDefault')) {
        keys.add('nativeChatPermissionMode')
      }
      const changed = Object.fromEntries(
        Object.entries(applied).filter(
          ([key, value]) => keys.has(key) && !Object.is(Reflect.get(before, key), value)
        )
      )
      return {
        value: {
          changed,
          settings: projectAgentLaunchSettings(applied, process.platform),
          reconcileHooks:
            updates.disabledTuiAgents !== undefined &&
            !haveSameDisabledTuiAgents(before.disabledTuiAgents, applied.disabledTuiAgents),
          reconcileHermesHooks: hermesLaunchNeedsPlugin(before, applied)
        },
        writtenHostIds: [],
        rollbackOnIndeterminate: permissionWrite,
        rollback: () => {
          if (state && masked) {
            state.inFlightPermissionMask = undefined
          }
          const rollback = agentLaunchSettingsRollbackUpdates(
            before,
            applied,
            store.getSettings(),
            updates
          )
          if (Object.keys(rollback).length > 0) {
            applySettings(rollback, { notifyListeners: false })
          }
        }
      }
    })
  } finally {
    if (masked && state) {
      state.inFlightPermissionMask = undefined
    }
    ticket?.release()
  }
  if (committed instanceof InvalidArgumentError) {
    throw committed
  }
  if (Object.keys(committed.changed).length) {
    store.notifySettingsChanged?.(committed.changed)
  }
  return committed
}
