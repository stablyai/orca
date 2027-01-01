import { createAiVaultAssociationObserver } from '../../ai-vault/ai-vault-projection-dependency'
import { invalidateAiVaultHostLegCache } from '../../ai-vault/ai-vault-host-leg-cache'
import { recordRemoteLayoutFrame } from '../../../remote-layout-snapshot/remote-layout-snapshot-recorder'
import {
  runtimeEnvironmentSubscriptionId,
  type RuntimeEnvironmentSubscribeArgs,
  type RuntimeEnvironmentSubscriptionHandlerDependencies
} from '../../../runtime/environments/subscriptions/runtime-environment-subscription-setup'
import {
  openTeammateViewSubscription,
  refuseEndedTeammateView
} from '../../../runtime/environments/teammate-view/teammate-view-window-subscription'
import { isTeammateViewSelector } from '../../../bots/team-share/teammate-view-caller'
import { refusedWindowCall } from '../../../runtime/environments/connectivity/main-only-host-methods'
import { subscribeRuntimeEnvironmentForDocument } from '../../../runtime/environments/subscriptions/runtime-environment-document-subscription'

import type { Store } from '../../../persistence/loading-store/store'
import { getRuntimeEnvironmentRegistryRoot } from '../../../runtime/environments/catalog/runtime-environment-registry-root'
import {
  pendingSubscriptions,
  remoteRuntimeSubscriptions
} from '../../../runtime/environments/saved-runtime-environments'
import type { DocumentDeliveryEndpoint } from '#shared/backend/document-delivery-endpoint'

export function serverSubscriptionDependencies(
  store: Store,
  shouldSkipRemoteLayoutFrame?: (environmentId: string) => boolean
): RuntimeEnvironmentSubscriptionHandlerDependencies {
  return {
    createAssociationObserver: (environmentId, identity) =>
      createAiVaultAssociationObserver(environmentId, identity, invalidateAiVaultHostLegCache),
    getUserDataPath: getRuntimeEnvironmentRegistryRoot,
    remoteRuntimeSubscriptions,
    pendingSubscriptions,
    recordLayoutFrame: (environmentId, method, response) => {
      if (shouldSkipRemoteLayoutFrame?.(environmentId)) {
        return
      }
      // COMPAT(paired-legacy-mirror): older servers without layout.remoteClient.v1 mirror remote frames into profile-state.db.
      recordRemoteLayoutFrame(store.parts.remoteLayoutSnapshots, environmentId, method, response)
    }
  }
}

export function openServerSubscription(
  args: RuntimeEnvironmentSubscriptionHandlerDependencies,
  document: DocumentDeliveryEndpoint,
  subscribe: RuntimeEnvironmentSubscribeArgs,
  fromWindow: () => boolean
) {
  const refused = refusedWindowCall(subscribe.method)
  if (refused) {
    return Promise.reject(new Error(refused.error.message))
  }
  const named = { ...subscribe, subscriptionId: runtimeEnvironmentSubscriptionId(subscribe) }
  return isTeammateViewSelector(subscribe.selector)
    ? openTeammateViewSubscription(document, named, fromWindow(), args.remoteRuntimeSubscriptions)
    : subscribeRuntimeEnvironmentForDocument(args, document, named).catch((error: unknown) =>
        refuseEndedTeammateView(document, named, error)
      )
}
