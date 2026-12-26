import { ipcMain } from 'electron'
import { registerRuntimeEnvironmentSubscriptionControls } from './runtime-environment-binary-payload'
import {
  runtimeEnvironmentSubscriptionId,
  type RuntimeEnvironmentSubscribeArgs,
  type RuntimeEnvironmentSubscriptionHandlerDependencies
} from '../../../runtime/environments/subscriptions/runtime-environment-subscription-setup'
import { isHostWindowDocument } from '../../../runtime/environments/teammate-view/teammate-view-channel'
import {
  openTeammateViewSubscription,
  refuseEndedTeammateView
} from '../../../runtime/environments/teammate-view/teammate-view-window-subscription'
import { isTeammateViewSelector } from '../../../bots/team-share/teammate-view-caller'
import { subscribeRuntimeEnvironmentForDocument } from '../../../runtime/environments/subscriptions/runtime-environment-document-subscription'
import { electronDocumentEndpoint } from '../../../backend-desktop/electron-document-endpoint'

export function registerRuntimeEnvironmentSubscriptionHandlers(
  args: RuntimeEnvironmentSubscriptionHandlerDependencies
): void {
  ipcMain.handle(
    'runtimeEnvironments:subscribe',
    (event, subscribe: RuntimeEnvironmentSubscribeArgs) => {
      const document = electronDocumentEndpoint(event)
      const named = { ...subscribe, subscriptionId: runtimeEnvironmentSubscriptionId(subscribe) }
      return isTeammateViewSelector(subscribe.selector)
        ? openTeammateViewSubscription(
            document,
            named,
            isHostWindowDocument(event),
            args.remoteRuntimeSubscriptions
          )
        : subscribeRuntimeEnvironmentForDocument(args, document, named).catch((error: unknown) =>
            refuseEndedTeammateView(document, named, error)
          )
    }
  )
  registerRuntimeEnvironmentSubscriptionControls(
    args.pendingSubscriptions,
    args.remoteRuntimeSubscriptions
  )
}
