import {
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-saved-drafts'
import { composeAnnotatedMessageText } from './mobile-native-chat-annotations'
import { shouldRestoreMobileNativeChatSendToOfflineQueue } from '../delivery/mobile-native-chat-in-flight-sends'
import { returnMobileNativeChatInFlightToOfflineQueue } from '../delivery/mobile-native-chat-offline-sends'
import {
  hydrateSavedMobileNativeChatInFlightAnnotations,
  readMobileNativeChatInFlightAnnotationsByScope
} from './mobile-native-chat-in-flight-annotations'
import {
  clearedBeforeRestore,
  restoreSavedMobileNativeChatDraftAnnotations
} from './mobile-native-chat-draft-annotations'
import { setMobileNativeChatAnnotationsSource } from './mobile-native-chat-annotations-persistence'
import {
  buildMobileNativeChatSavedTabAnnotations,
  type MobileNativeChatSavedTabAnnotations
} from './mobile-native-chat-saved-annotations'

// A single paused card keeps the original recipient, attachments and surviving notes together.
export function returnPausedInFlightSend(
  scope: string,
  destination: MobileNativeChatDraftDestination,
  send: MobileNativeChatInFlightSend
): boolean {
  if (
    !shouldRestoreMobileNativeChatSendToOfflineQueue(send) &&
    !send.targetUnavailable &&
    !(send.queuedDuringWork && send.omitFromHistory)
  ) {
    return false
  }
  const text =
    send.composerText === undefined
      ? send.text
      : composeAnnotatedMessageText(send.composerText, send.annotations ?? [])
  if (text.trim() || send.images.length || send.files.length) {
    returnMobileNativeChatInFlightToOfflineQueue(scope, destination.active, { ...send, text })
  }
  return true
}

setMobileNativeChatAnnotationsSource({
  saved: () => {
    const saved = new Map<string, MobileNativeChatSavedTabAnnotations>()
    const inFlightByScope = readMobileNativeChatInFlightAnnotationsByScope()
    const scopes = [...mobileNativeChatDraftInputScopes(), ...inFlightByScope.keys()]
    for (const scope of new Set(scopes)) {
      const inputs = readMobileNativeChatDraftInputs(scope)
      const entry = buildMobileNativeChatSavedTabAnnotations({
        annotations: inputs.annotations,
        inFlight: inFlightByScope.get(scope) ?? []
      })
      if (entry) {
        saved.set(scope, entry)
      }
    }
    return saved
  },
  restore: (scope, saved, merge) => {
    if (saved.inFlight?.length) {
      hydrateSavedMobileNativeChatInFlightAnnotations(
        scope,
        saved.inFlight,
        clearedBeforeRestore(scope)
      )
    }
    restoreSavedMobileNativeChatDraftAnnotations(
      scope,
      saved.annotations,
      merge ? 'annotations' : 'none'
    )
  }
})
