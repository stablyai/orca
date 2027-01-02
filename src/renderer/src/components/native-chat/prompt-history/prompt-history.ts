import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isBrowserAttachmentFileToken } from '@/lib/files/drop/browser-attachment-files'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { sameNativeChatComposerDraftImages } from '@/store/native-chat/drafts/native-chat-composer-draft-comparison'
import { reconcileRestoredImageChecks } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { appendToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  getNativeChatStagedFilePaths,
  stageNativeChatDraftFile
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { offersPromptHistory } from './prompt-history-offer'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  readPastedTexts,
  restorePastedTexts,
  sentPromptText,
  withNewPasteIds
} from './sent-prompt-pastes'
import { changeSentPrompts, readSentPrompts, type SentPrompt } from './prompt-history-storage'

const NO_PROMPTS: readonly SentPrompt[] = []
let shown: { profileId: string; prompts: readonly SentPrompt[] } | null = null
const listeners = new Set<() => void>()
let channel: BroadcastChannel | null = null

function publish(profileId: string, prompts: readonly SentPrompt[]): void {
  shown = { profileId, prompts }
  listeners.forEach((listener) => listener())
}

const load = (profileId: string): Promise<void> =>
  readSentPrompts(profileId).then((prompts) => publish(profileId, prompts), warn)

/** Other windows show the same list, so what one clears leaves them all. */
function otherWindows(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('orca-prompt-history')
    channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (shown && shown.profileId === data) {
        void load(shown.profileId)
      }
    }
  }
  return channel
}

const subscribe = (listener: () => void): (() => void) => {
  otherWindows()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const warn = (error: unknown): void => console.warn('[prompt-history] storage failed', error)

async function change(
  profileId: string | null,
  apply: (prompts: SentPrompt[]) => readonly SentPrompt[]
): Promise<boolean> {
  if (!profileId) {
    return false
  }
  try {
    publish(profileId, await changeSentPrompts(profileId, apply))
    otherWindows()?.postMessage(profileId)
    return true
  } catch (error) {
    warn(error)
    return false
  }
}

const activeProfileId = (): string | null => useAppStore.getState().activeOrcaProfileId

const isEnabled = (): boolean => useAppStore.getState().settings?.nativeChatPromptHistory !== false

/** The settings file can turn history off too, and "off" promises nothing stays saved. */
export async function deleteHiddenPrompts(profileId: string): Promise<void> {
  const kept = await readSentPrompts(profileId).catch(() => [])
  if (kept.length > 0) {
    await change(profileId, () => [])
  }
}

/** What was sent from the start page, newest first; read again each time the page shows. */
export function useSentPrompts(active: boolean): readonly SentPrompt[] {
  const profileId = useAppStoreKey('activeOrcaProfileId')
  const enabled = useAppStoreKey('settings', offersPromptHistory)
  useEffect(() => {
    if (active && enabled && profileId) {
      void load(profileId)
    }
  }, [active, enabled, profileId])
  return useSyncExternalStore(subscribe, () =>
    enabled && shown && shown.profileId === profileId ? shown.prompts : NO_PROMPTS
  )
}

/** Called before the launch, so the prompt outlives one that fails. */
export function rememberSentPrompt(
  scope: string,
  { text, images, document, skillOrigin, pastedTextFiles }: NativeChatComposerDraft,
  sentTo: string | undefined
): void {
  // Nothing is saved where the list is not shown.
  if (
    !offersPromptHistory(useAppStore.getState().settings) ||
    (text.trim() === '' && images.length === 0)
  ) {
    return
  }
  const sent: SentPrompt = {
    id: createNonSecureContextUuid(),
    draft: { text, images, document, skillOrigin, pastedTextFiles, savedAt: Date.now() },
    stagedPaths: getNativeChatStagedFilePaths(currentDraftScope(scope)).filter(
      (path) => !isBrowserAttachmentFileToken(path)
    ),
    ...(sentTo ? { sentTo } : {})
  }
  const profileId = activeProfileId()
  const isSameDraft = ({ draft }: SentPrompt): boolean =>
    draft.text === text && sameNativeChatComposerDraftImages(draft.images, images)
  const saved = change(profileId, (prompts) => {
    // A retry keeps the pastes read the first time: their files may be gone by now.
    const pastedTexts = prompts.find(isSameDraft)?.pastedTexts
    return [
      { ...sent, ...(pastedTexts ? { pastedTexts } : {}) },
      ...prompts.filter((prompt) => !isSameDraft(prompt))
    ]
  })
  if (pastedTextFiles && Object.keys(pastedTextFiles).length > 0) {
    // Read after the prompt itself is safe, which must not wait for its files.
    void Promise.all([readPastedTexts(pastedTextFiles), saved]).then(([pastedTexts]) =>
      change(profileId, (prompts) => {
        const at = prompts.findIndex((prompt) => prompt.id === sent.id)
        // Sent again, removed or cleared while its files were read.
        if (at === -1) {
          return prompts
        }
        const full = { ...sent, pastedTexts: { ...prompts[at].pastedTexts, ...pastedTexts } }
        const text = sentPromptText(full)
        // A paste used again has a new id, so only its text shows that it was sent before.
        const isSentBefore = (prompt: SentPrompt): boolean =>
          sentPromptText(prompt) === text &&
          sameNativeChatComposerDraftImages(prompt.draft.images, images)
        return [
          ...prompts.slice(0, at),
          full,
          ...prompts.slice(at + 1).filter((prompt) => !isSentBefore(prompt))
        ]
      })
    )
  }
}

export function restoreSentPrompt(reference: string, prompt: SentPrompt): void {
  const scope = currentDraftScope(reference)
  const {
    draft: { savedAt: _savedAt, ...draft },
    stagedPaths,
    pastedTexts = {}
  } = withNewPasteIds(prompt)
  const pastedTextFiles = Object.fromEntries(
    Object.entries(draft.pastedTextFiles ?? {}).filter(([id]) => !Object.hasOwn(pastedTexts, id))
  )
  restorePastedTexts(scope, pastedTexts, () => {
    // Its files may be gone by now, which the box says itself.
    reconcileRestoredImageChecks(scope, draft.images, [])
    appendToNativeChatComposerDraft(scope, { ...draft, pastedTextFiles })
    stagedPaths.forEach((path) => stageNativeChatDraftFile(scope, path))
  })
}

function saveFailed(): void {
  toast.error(
    translate('startPage.promptHistory.changeFailed', "Couldn't change your prompt history")
  )
}

/** Deletes the matching prompts and returns them; null, once the user is told, when it failed. */
async function take(
  profileId: string | null,
  matches: (prompt: SentPrompt) => boolean
): Promise<readonly SentPrompt[] | null> {
  let taken: readonly SentPrompt[] = NO_PROMPTS
  const deleted = await change(profileId, (prompts) => {
    taken = prompts.filter(matches)
    return prompts.filter((prompt) => !matches(prompt))
  })
  if (!deleted) {
    saveFailed()
    return null
  }
  return taken
}

/** Newest first again, with whatever was sent meanwhile. */
async function putBack(profileId: string | null, taken: readonly SentPrompt[]): Promise<void> {
  const saved = await change(profileId, (prompts) =>
    [...prompts, ...taken].toSorted((a, b) => b.draft.savedAt - a.draft.savedAt)
  )
  if (!saved) {
    saveFailed()
  }
}

async function takeWithUndo(
  matches: (prompt: SentPrompt) => boolean,
  message: string
): Promise<void> {
  const profileId = activeProfileId()
  const taken = await take(profileId, matches)
  if (taken) {
    toast.message(message, {
      action: {
        label: translate('startPage.promptHistory.undo', 'Undo'),
        // Turned off since, nothing may be saved again.
        onClick: () => void (isEnabled() && putBack(profileId, taken))
      }
    })
  }
}

export const removeSentPrompt = (id: string): Promise<void> =>
  takeWithUndo(
    (prompt) => prompt.id === id,
    translate('startPage.promptHistory.removed', 'Prompt removed from history')
  )

export const clearSentPrompts = (): Promise<void> =>
  takeWithUndo(() => true, translate('startPage.promptHistory.cleared', 'Prompt history cleared'))

/** Off also deletes what was kept: a hidden list nobody can reach should not stay on disk. */
export async function setPromptHistoryEnabled(enabled: boolean): Promise<void> {
  const profileId = activeProfileId()
  const taken = enabled ? NO_PROMPTS : await take(profileId, () => true)
  if (!taken) {
    return
  }
  try {
    await appStoreActions.updateSettingsOrThrow({ nativeChatPromptHistory: enabled })
  } catch (error) {
    warn(error)
    saveFailed()
    if (taken.length > 0) {
      await putBack(profileId, taken)
    }
    return
  }
  if (enabled) {
    return
  }
  toast.message(translate('startPage.promptHistory.turnedOff', 'Prompt history is off'), {
    description: translate(
      'startPage.promptHistory.turnedOffDetail',
      'Saved prompts were deleted. Turn it back on in Settings > Chat & voice > Chat UI.'
    ),
    action: {
      label: translate('startPage.promptHistory.undo', 'Undo'),
      // On first: while it is off, whatever is put back is deleted again.
      onClick: () =>
        void setPromptHistoryEnabled(true).then(() =>
          isEnabled() ? putBack(profileId, taken) : undefined
        )
    }
  })
}
