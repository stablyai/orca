import {
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import {
  readMobileNativeChatInFlightSendsByScope,
  savedMobileNativeChatFiles
} from '../delivery/mobile-native-chat-in-flight-sends'
import {
  mobileNativeChatOfflineSendScopes,
  savedMobileNativeChatOfflineSends
} from '../delivery/mobile-native-chat-offline-sends'
import {
  buildMobileNativeChatSavedDraft,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

export function snapshotChatDrafts(
  drafts: ReadonlyMap<string, { skillOrigin?: string; omitFromHistory?: boolean }>,
  userText: (scope: string) => string
) {
  const saved = new Map<string, MobileNativeChatSavedDraft>()
  const inFlightByScope = readMobileNativeChatInFlightSendsByScope()
  const scopes = [
    ...drafts.keys(),
    ...mobileNativeChatDraftInputScopes(),
    ...inFlightByScope.keys(),
    ...mobileNativeChatOfflineSendScopes()
  ]
  for (const scope of new Set(scopes)) {
    const inFlight = inFlightByScope.get(scope) ?? []
    const inputs = readMobileNativeChatDraftInputs(scope)
    const draft = buildMobileNativeChatSavedDraft({
      text: userText(scope),
      omitFromHistory: drafts.get(scope)?.omitFromHistory,
      skills: inputs.skills,
      skillOrigin: drafts.get(scope)?.skillOrigin,
      images: inputs.images,
      files: savedMobileNativeChatFiles(inputs.files),
      inFlight,
      queued: savedMobileNativeChatOfflineSends(scope, inFlight),
      targetSelection: inputs.targetSelection
    })
    if (draft) {
      saved.set(scope, draft)
    }
  }
  return saved
}
