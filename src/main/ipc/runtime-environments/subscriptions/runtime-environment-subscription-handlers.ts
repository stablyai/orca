import { ipcMain } from 'electron'
import { registerRuntimeEnvironmentSubscriptionControls } from './runtime-environment-binary-payload'
import type {
  RuntimeEnvironmentSubscribeArgs,
  RuntimeEnvironmentSubscriptionHandlerDependencies
} from '../../../runtime/environments/subscriptions/runtime-environment-subscription-setup'
import { openServerSubscription } from '../server-subscriptions'
import { isHostWindowDocument } from '../host-window-document'
import { electronDocumentEndpoint } from '../../../backend-desktop/electron-document-endpoint'

export function registerRuntimeEnvironmentSubscriptionHandlers(
  args: RuntimeEnvironmentSubscriptionHandlerDependencies
): void {
  ipcMain.handle(
    'runtimeEnvironments:subscribe',
    (event, subscribe: RuntimeEnvironmentSubscribeArgs) => {
      const document = electronDocumentEndpoint(event)
      return openServerSubscription(args, document, subscribe, () => isHostWindowDocument(event))
    }
  )
  registerRuntimeEnvironmentSubscriptionControls(
    args.pendingSubscriptions,
    args.remoteRuntimeSubscriptions
  )
}
