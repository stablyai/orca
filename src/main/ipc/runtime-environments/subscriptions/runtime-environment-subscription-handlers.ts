import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { registerRuntimeEnvironmentSubscriptionControls } from './runtime-environment-binary-payload'
import {
  runtimeEnvironmentSubscriptionId,
  type RuntimeEnvironmentSubscribeArgs,
  type RuntimeEnvironmentSubscriptionHandlerDependencies
} from './runtime-environment-subscription-setup'
import { isHostWindowDocument } from '../teammate-view/teammate-view-channel'
import { openTeammateViewSubscription } from '../teammate-view/teammate-view-window-subscription'
import { isTeammateViewSelector } from '../../../bots/team-share/teammate-view-caller'
import { subscribeRuntimeEnvironmentForDocument } from './runtime-environment-document-subscription'
import { electronDocumentEndpoint } from '../../../backend-desktop/electron-document-endpoint'

export function registerRuntimeEnvironmentSubscriptionHandlers(
  args: RuntimeEnvironmentSubscriptionHandlerDependencies,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('runtimeEnvironments:subscribe', (event, subscribe: RuntimeEnvironmentSubscribeArgs) =>
    isTeammateViewSelector(subscribe.selector)
      ? openTeammateViewSubscription(
          electronDocumentEndpoint(event),
          { ...subscribe, subscriptionId: runtimeEnvironmentSubscriptionId(subscribe) },
          isHostWindowDocument(event),
          args.remoteRuntimeSubscriptions
        )
      : subscribeRuntimeEnvironmentForDocument(args, electronDocumentEndpoint(event), subscribe)
  )
  registerRuntimeEnvironmentSubscriptionControls(
    args.pendingSubscriptions,
    args.remoteRuntimeSubscriptions,
    ipc
  )
}
