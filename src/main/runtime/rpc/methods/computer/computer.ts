import {
  callComputerSidecarAction,
  callComputerSidecarCapabilities,
  callComputerSidecarCaptureWindow,
  callComputerSidecarLaunchApp,
  callComputerSidecarListApps,
  callComputerSidecarListWindows,
  callComputerSidecarSnapshot
} from '../../../../computer/sidecar-transport/sidecar-client'
import { assertTeamAllowsComputerUse } from '../../../../computer/computer-team-policy'
import { ComputerLivePreview } from '../../../../computer/computer-live-preview'
import type { ComputerSnapshotResult } from '../../../../../shared/computer/computer-use-runtime-types'
import { defineMethod, type RpcContext } from '../../core'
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
  ComputerLivePreviewParams,
  ComputerPermissionsStatusParams
} from '../../../../../shared/rpc-contract/computer/computer-params'

const livePreview = new ComputerLivePreview(callComputerSidecarCaptureWindow)

/** Runs a call aimed at one app's window and remembers that window for the calling chat's live preview. */
async function targeted(
  { callerSessionId, ...params }: { callerSessionId?: string },
  ctx: RpcContext,
  method: 'getAppState' | Parameters<typeof callComputerSidecarAction>[0]
): Promise<ComputerSnapshotResult> {
  const result =
    method === 'getAppState'
      ? await callComputerSidecarSnapshot(params)
      : await callComputerSidecarAction(method, params)
  livePreview.note(callerSessionId, ctx, result, method === 'click')
  return result
}

export const COMPUTER_METHODS = [
  defineMethod({
    name: 'computer.capabilities',
    permission: 'workspace',
    share: 'not-shared',
    params: ComputerCapabilitiesParams,
    handler: async () => {
      return await callComputerSidecarCapabilities()
    }
  }),
  defineMethod({
    name: 'computer.listApps',
    permission: 'desktop-control',
    share: 'not-shared',
    params: ListApps,
    handler: async () => {
      return await callComputerSidecarListApps()
    }
  }),
  defineMethod({
    name: 'computer.permissions',
    permission: 'desktop-control',
    share: 'not-shared',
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
    params: ComputerPermissionsStatusParams,
    handler: async () => {
      const { computerUsePermissionStatusGate } =
        await import('../../../../computer/macos-permissions/macos-computer-use-permission-status-gate')
      return computerUsePermissionStatusGate.read()
    }
  }),
  defineMethod({
    name: 'computer.livePreview',
    permission: 'desktop-control',
    share: 'not-shared',
    params: ComputerLivePreviewParams,
    handler: async (params) => {
      return await livePreview.read(params.sessionId, params.frame === true, params.scope)
    }
  }),
  defineMethod({
    name: 'computer.launchApp',
    permission: 'desktop-control',
    share: 'not-shared',
    params: LaunchApp,
    handler: async (params) => {
      return await callComputerSidecarLaunchApp(params)
    }
  }),
  defineMethod({
    name: 'computer.listWindows',
    permission: 'desktop-control',
    share: 'not-shared',
    params: ListWindows,
    handler: async (params) => {
      return await callComputerSidecarListWindows(params)
    }
  }),
  defineMethod({
    name: 'computer.getAppState',
    permission: 'desktop-control',
    share: 'not-shared',
    params: ComputerObserveTarget,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'getAppState')
    }
  }),
  defineMethod({
    name: 'computer.click',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Click,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'click')
    }
  }),
  defineMethod({
    name: 'computer.performSecondaryAction',
    permission: 'desktop-control',
    share: 'not-shared',
    params: PerformSecondaryAction,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'performSecondaryAction')
    }
  }),
  defineMethod({
    name: 'computer.scroll',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Scroll,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'scroll')
    }
  }),
  defineMethod({
    name: 'computer.drag',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Drag,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'drag')
    }
  }),
  defineMethod({
    name: 'computer.typeText',
    permission: 'desktop-control',
    share: 'not-shared',
    params: TypeText,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'typeText')
    }
  }),
  defineMethod({
    name: 'computer.pressKey',
    permission: 'desktop-control',
    share: 'not-shared',
    params: PressKey,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'pressKey')
    }
  }),
  defineMethod({
    name: 'computer.hotkey',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Hotkey,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'hotkey')
    }
  }),
  defineMethod({
    name: 'computer.pasteText',
    permission: 'desktop-control',
    share: 'not-shared',
    params: PasteText,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'pasteText')
    }
  }),
  defineMethod({
    name: 'computer.setValue',
    permission: 'desktop-control',
    share: 'not-shared',
    params: SetValue,
    handler: async (params, ctx) => {
      return await targeted(params, ctx, 'setValue')
    }
  })
]
