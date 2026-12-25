import type { Store } from '../../../persistence/loading-store/store'
import {
  createRemoteRuntimeHostChatNamingPushState,
  serializeRemoteRuntimeHostChatNamingPushState,
  type RemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-push'

export function createRegisteredChatNamingPushState(
  store: Pick<Store, 'getSettings' | 'updateSettings'>,
  isCurrent: () => boolean
): RemoteRuntimeHostChatNamingPushState {
  const state = createRemoteRuntimeHostChatNamingPushState(
    store.getSettings().remoteHostChatNamingPushState ?? {},
    () => {
      if (!isCurrent()) {
        return
      }
      try {
        store.updateSettings(
          { remoteHostChatNamingPushState: serializeRemoteRuntimeHostChatNamingPushState(state) },
          { notifyListeners: true }
        )
      } catch (error) {
        console.warn('[remote-hosts] Could not save chat naming push state:', error)
      }
    }
  )
  state.isCurrent = isCurrent
  return state
}
