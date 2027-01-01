import { durableDraftRowKey } from '../../drafts/durable-draft-rows'
import { hostDraftBackend } from '../../drafts/host-draft-backend'
import {
  isPageStorageKey,
  PAGE_STORAGE_MAX_VALUE_CHARS,
  workspaceScopedKey
} from '../../mobile-web-shell/page-storage/page-storage-keys'
import { encodeLegacySlot } from '../../session/native-chat/composer/drafts/mobile-native-chat-fallback-draft-slot'
import {
  parseSavedDrafts,
  savedDraftsValue
} from '../../session/native-chat/composer/drafts/mobile-native-chat-saved-drafts'
import {
  persistMirroredReadBack,
  readMirroredKeyOrStore
} from '../../storage/mirrored-storage-keys'

let pending = Promise.resolve(false)

// A session page imports and removes this slot. Reusing native's cached workspace would resurrect old drafts.
export function seedLauncherChatDraft(
  hostId: string | undefined,
  worktreeId: string,
  tabId: string | undefined,
  text: string | undefined
): Promise<boolean> {
  const draft = text?.trim()
  if (!hostId || !tabId || !draft) {
    return Promise.resolve(false)
  }
  pending = pending
    .then(async () => {
      const key = workspaceScopedKey('orca:terminalDrafts:', hostId, worktreeId)
      if (!isPageStorageKey(key)) {
        return false
      }
      // A page may be importing the whole slot and will delete it, including any later additions.
      if ((await readMirroredKeyOrStore(key)) !== null) {
        return false
      }
      // Check the device row after the slot: a just-finished import takes precedence there.
      const row = hostDraftBackend(durableDraftRowKey(hostId, 'chat', worktreeId, ''))
      const stored = await row.read()
      if (!stored.ok || parseSavedDrafts(stored.value).has(tabId)) {
        return false
      }
      const drafts = new Map([
        [tabId, { text: draft, skills: [], images: [], files: [], inFlight: [] }]
      ])
      const encoded = encodeLegacySlot(savedDraftsValue(drafts))
      return (
        encoded !== null &&
        encoded.length <= PAGE_STORAGE_MAX_VALUE_CHARS &&
        (await persistMirroredReadBack(key, encoded)) === encoded
      )
    })
    .catch(() => false)
  return pending
}
