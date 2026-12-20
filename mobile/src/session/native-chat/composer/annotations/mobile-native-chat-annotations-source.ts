import {
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-saved-drafts'
import { returnMobileNativeChatInFlightToOfflineQueue } from '../delivery/mobile-native-chat-offline-sends'
import {
  hydrateSavedMobileNativeChatInFlightAnnotations,
  readMobileNativeChatInFlightAnnotationsByScope
} from './mobile-native-chat-in-flight-annotations'
import {
  restoreMobileNativeChatDraftAnnotations,
  restoreSavedMobileNativeChatDraftAnnotations,
  returnedInFlightComposerText
} from './mobile-native-chat-draft-annotations'
import { setMobileNativeChatAnnotationsSource } from './mobile-native-chat-annotations-persistence'
import {
  buildMobileNativeChatSavedTabAnnotations,
  type MobileNativeChatSavedTabAnnotations
} from './mobile-native-chat-saved-annotations'

/**
 * Restores a cross-agent (`targetSelection`) in-flight send:
 * when annotations are present, puts them back in the tray and queues only non-annotation payload
 * so neither offline drain nor Send all can duplicate annotation Markdown.
 */
export function returnTargetSelectionInFlightSend(
  scope: string,
  destination: MobileNativeChatDraftDestination,
  send: MobileNativeChatInFlightSend
): boolean {
  if (!send.targetSelection) {
    return false
  }
  if (!send.annotations?.length && send.composerText === undefined) {
    return returnMobileNativeChatInFlightToOfflineQueue(scope, destination.active, send)
  }
  if (destination.active && send.annotations?.length) {
    restoreMobileNativeChatDraftAnnotations(destination, send.annotations)
  }
  const composerText = returnedInFlightComposerText(send)
  if (composerText.trim() !== '' || send.images.length > 0 || send.files.length > 0) {
    returnMobileNativeChatInFlightToOfflineQueue(scope, destination.active, {
      ...send,
      text: composerText,
      annotations: undefined,
      composerText: undefined
    })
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
      hydrateSavedMobileNativeChatInFlightAnnotations(scope, saved.inFlight)
    }
    if (merge) {
      restoreMobileNativeChatDraftAnnotations(scope, saved.annotations)
    } else {
      restoreSavedMobileNativeChatDraftAnnotations(scope, saved.annotations)
    }
  }
})
