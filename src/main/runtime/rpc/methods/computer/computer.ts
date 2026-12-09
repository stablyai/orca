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
import { computerLivePreviewTargets } from '../../../../computer/live-preview/computer-live-preview-targets'
import { ComputerLivePreviewReader } from '../../../../computer/live-preview/computer-live-preview'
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

const livePreview = new ComputerLivePreviewReader(
  computerLivePreviewTargets,
  callComputerSidecarCaptureWindow
)

/** Runs a targeted call and records its window for the calling chat's live preview. */
async function targetedCall<P extends { callerSessionId?: string }, R>(
  params: P,
  ctx: RpcContext,
  run: (params: Omit<P, 'callerSessionId'>) => Promise<R>
): Promise<R> {
  const { callerSessionId, ...forwarded } = params
  const result = await run(forwarded)
  // A session id names a chat only on its own host, and only this host's CLI can claim one.
  if (callerSessionId && ctx.caller?.kind === 'local-cli' && ctx.pairedDeviceId === undefined) {
    computerLivePreviewTargets.note(callerSessionId, result)
  }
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
      return await livePreview.read(params.sessionId, {
        frame: params.frame === true,
        maxEdge: params.maxEdge ?? 960
      })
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
      return await targetedCall(params, ctx, callComputerSidecarSnapshot)
    }
  }),
  defineMethod({
    name: 'computer.click',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Click,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('click', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.performSecondaryAction',
    permission: 'desktop-control',
    share: 'not-shared',
    params: PerformSecondaryAction,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('performSecondaryAction', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.scroll',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Scroll,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('scroll', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.drag',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Drag,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('drag', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.typeText',
    permission: 'desktop-control',
    share: 'not-shared',
    params: TypeText,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('typeText', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.pressKey',
    permission: 'desktop-control',
    share: 'not-shared',
    params: PressKey,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('pressKey', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.hotkey',
    permission: 'desktop-control',
    share: 'not-shared',
    params: Hotkey,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('hotkey', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.pasteText',
    permission: 'desktop-control',
    share: 'not-shared',
    params: PasteText,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('pasteText', forwarded)
      )
    }
  }),
  defineMethod({
    name: 'computer.setValue',
    permission: 'desktop-control',
    share: 'not-shared',
    params: SetValue,
    handler: async (params, ctx) => {
      return await targetedCall(params, ctx, (forwarded) =>
        callComputerSidecarAction('setValue', forwarded)
      )
    }
  })
]
