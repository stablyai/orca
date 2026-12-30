import {
  callComputerSidecarAction,
  callComputerSidecarCancelRun,
  callComputerSidecarCapabilities,
  callComputerSidecarLaunchApp,
  callComputerSidecarListApps,
  callComputerSidecarListWindows,
  callComputerSidecarRunSteps,
  callComputerSidecarSnapshot
} from '../../../../computer/sidecar-transport/sidecar-client'
import { assertTeamAllowsComputerUse } from '../../../../computer/computer-team-policy'
import { RuntimeClientError } from '../../../../computer/runtime-client-error'
import { isComputerBatchEnabled } from '../../../../computer/batch/computer-batch-setting'
import {
  stopComputerBatchRun,
  runOverseenComputerBatch
} from '../../../../computer/batch/computer-batch-oversight'
import { defineMethod } from '../../core'
import {
  Click,
  ComputerObserveTarget,
  ComputerPermissions,
  Drag,
  Hotkey,
  LaunchApp,
  ListApps,
  ListWindows,
  PasteText,
  PerformSecondaryAction,
  PressKey,
  Scroll,
  SetValue,
  TypeText
} from '../../../../../shared/rpc-contract/computer/computer-schemas-params'
import {
  ComputerCapabilitiesParams,
  ComputerPermissionsStatusParams
} from '../../../../../shared/rpc-contract/computer/computer-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  ComputerCancelRunParams,
  ComputerRunStepsParams
} from '#shared/rpc-contract/computer/computer-batch-params'

export const COMPUTER_METHODS = [
  defineMethod({
    name: 'computer.capabilities',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ComputerCapabilitiesParams,
    handler: async () => {
      return await callComputerSidecarCapabilities()
    }
  }),
  defineMethod({
    name: 'computer.listApps',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListApps,
    handler: async () => {
      return await callComputerSidecarListApps()
    }
  }),
  defineMethod({
    name: 'computer.permissions',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ComputerPermissions,
    handler: async (params) => {
      assertTeamAllowsComputerUse()
      const { openComputerUsePermissions } =
        await import('../../../../computer/macos-permissions/macos-computer-use-permissions')
      return openComputerUsePermissions(params.id, { skipGranted: params.skipGranted === true })
    }
  }),
  defineMethod({
    name: 'computer.permissionsStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ComputerPermissionsStatusParams,
    handler: async (): Promise<RpcResultByMethod['computer.permissionsStatus']> => {
      const { computerUsePermissionStatusGate } =
        await import('../../../../computer/macos-permissions/macos-computer-use-permission-status-gate')
      return computerUsePermissionStatusGate.read()
    }
  }),
  defineMethod({
    name: 'computer.launchApp',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LaunchApp,
    handler: async (params) => {
      return await callComputerSidecarLaunchApp(params)
    }
  }),
  defineMethod({
    name: 'computer.listWindows',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListWindows,
    handler: async (params) => {
      return await callComputerSidecarListWindows(params)
    }
  }),
  defineMethod({
    name: 'computer.getAppState',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ComputerObserveTarget,
    handler: async (params) => {
      return await callComputerSidecarSnapshot(params)
    }
  }),
  defineMethod({
    name: 'computer.click',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: Click,
    handler: async (params) => {
      return await callComputerSidecarAction('click', params)
    }
  }),
  defineMethod({
    name: 'computer.performSecondaryAction',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PerformSecondaryAction,
    handler: async (params) => {
      return await callComputerSidecarAction('performSecondaryAction', params)
    }
  }),
  defineMethod({
    name: 'computer.scroll',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: Scroll,
    handler: async (params) => {
      return await callComputerSidecarAction('scroll', params)
    }
  }),
  defineMethod({
    name: 'computer.drag',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: Drag,
    handler: async (params) => {
      return await callComputerSidecarAction('drag', params)
    }
  }),
  defineMethod({
    name: 'computer.typeText',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TypeText,
    handler: async (params) => {
      return await callComputerSidecarAction('typeText', params)
    }
  }),
  defineMethod({
    name: 'computer.pressKey',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PressKey,
    handler: async (params) => {
      return await callComputerSidecarAction('pressKey', params)
    }
  }),
  defineMethod({
    name: 'computer.hotkey',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: Hotkey,
    handler: async (params) => {
      return await callComputerSidecarAction('hotkey', params)
    }
  }),
  defineMethod({
    name: 'computer.pasteText',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PasteText,
    handler: async (params) => {
      return await callComputerSidecarAction('pasteText', params)
    }
  }),
  defineMethod({
    name: 'computer.setValue',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SetValue,
    handler: async (params) => {
      return await callComputerSidecarAction('setValue', params)
    }
  }),
  defineMethod({
    name: 'computer.runSteps',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ComputerRunStepsParams,
    handler: async (params, { runtime }) => {
      if (!isComputerBatchEnabled(runtime.parts.host.requireStore().getSettings())) {
        throw new RuntimeClientError(
          'computer_batch_disabled',
          'Step batches are off. The user can turn on "Fast computer use" in Settings > Experimental; until then use the single orca computer commands.'
        )
      }
      return await runOverseenComputerBatch(params, callComputerSidecarRunSteps)
    }
  }),
  // Not behind the setting: stopping must keep working after the setting is turned off mid-batch.
  defineMethod({
    name: 'computer.cancelRun',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ComputerCancelRunParams,
    handler: async (params) => {
      // Why not the helper alone: a batch that is queued or waiting for the user's approval is not in it.
      const cancelled = await stopComputerBatchRun(
        params.runId,
        async (runId) => (await callComputerSidecarCancelRun(runId ? { runId } : {})).cancelled
      )
      return { cancelled }
    }
  })
]
