import { ipcMain } from 'electron'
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
import {
  authorizeNativeChatResponse,
  createReasoningDeliveryDecoder,
  reasoningDocumentToken,
  reasoningTranslationAuthorizationGeneration
} from '../../../native-chat/translation/reasoning-translation-authorization'

export function registerRuntimeEnvironmentSubscriptionHandlers(
  args: RuntimeEnvironmentSubscriptionHandlerDependencies
): void {
  ipcMain.handle(
    'runtimeEnvironments:subscribe',
    (event, subscribe: RuntimeEnvironmentSubscribeArgs) => {
      const sender = event.sender
      const documentToken = reasoningDocumentToken(event.senderFrame)
      const generation = reasoningTranslationAuthorizationGeneration(sender.id)
      const endpoint = electronDocumentEndpoint(event)
      const decodeDelivery = createReasoningDeliveryDecoder(subscribe.method)
      return isTeammateViewSelector(subscribe.selector)
        ? openTeammateViewSubscription(
            endpoint,
            { ...subscribe, subscriptionId: runtimeEnvironmentSubscriptionId(subscribe) },
            isHostWindowDocument(event),
            args.remoteRuntimeSubscriptions
          )
        : subscribeRuntimeEnvironmentForDocument(args, endpoint, subscribe, (response) => {
            const decoded = decodeDelivery ? decodeDelivery(response) : response
            if (decoded) {
              authorizeNativeChatResponse(
                sender,
                documentToken,
                subscribe.method,
                decoded,
                generation
              )
            }
          })
    }
  )
  registerRuntimeEnvironmentSubscriptionControls(
    args.pendingSubscriptions,
    args.remoteRuntimeSubscriptions
  )
}
