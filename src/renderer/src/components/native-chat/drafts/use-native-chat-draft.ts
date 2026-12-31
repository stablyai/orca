import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  withIndependentNativeChatComposerDraft,
  withNativeChatComposerDraftAddition
} from '@/store/native-chat/drafts/native-chat-composer-draft-addition'

import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  subscribeToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  type NativeChatDraftAppend,
  subscribeToNativeChatComposerDraftAppend
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'

type DraftWriteOptions = { unsaved?: boolean; fromEditor?: boolean }

/** Text appended mid-IME-composition: saved at once, shown once the composition settles. */
type CompositionHold = {
  scopeKey: string
  shown: string
  merged: string
  pastedTextFiles: NativeChatComposerDraft['pastedTextFiles']
  base: NativeChatComposerDraft
  additions: NativeChatDraftAppend[]
}

/** Mutate the durable scope store’s current draft, never a composer copy, so unsent text survives toggles, remounts and restarts. */
export function useNativeChatDraft(
  scopeKey: string,
  isComposing: () => boolean
): {
  draft: string
  setDraft: (next: string | ((previous: string) => string), options?: DraftWriteOptions) => void
  /** Shows text appended during an IME composition, which owns the field until it settles. */
  flushDraftAppends: () => void
} {
  // Only the visible candidate needs state. Late paste paths are updated in the ref.
  const holdRef = useRef<CompositionHold | null>(null)
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribeToNativeChatComposerDraft(scopeKey, () => {
        const held = holdRef.current
        if (held?.scopeKey === scopeKey) {
          // A returned paste can finish before the editor writes its visible candidate alone.
          const { text, pastedTextFiles } = readNativeChatComposerDraft(scopeKey)
          if (text === held.merged && pastedTextFiles !== held.pastedTextFiles) {
            holdRef.current = { ...held, pastedTextFiles }
          }
        }
        listener()
      }),
    [scopeKey]
  )
  const stored = useSyncExternalStore(subscribe, () => readNativeChatDraftCache(scopeKey))
  const [hold, setHold] = useState<CompositionHold | null>(null)
  const updateHold = useCallback((next: CompositionHold | null) => {
    holdRef.current = next
    setHold(next)
  }, [])
  useEffect(
    () => () => {
      holdRef.current = null
    },
    []
  )

  useEffect(
    () =>
      subscribeToNativeChatComposerDraftAppend(scopeKey, (addition, previous) => {
        if (!isComposing()) {
          return
        }
        const held = holdRef.current?.scopeKey === scopeKey ? holdRef.current : null
        // Attachments are already live and may be removed while composition continues.
        const input =
          typeof addition !== 'function' && (addition.images?.length || addition.pastedTextFiles)
            ? { ...addition, images: undefined, pastedTextFiles: undefined }
            : addition
        const { text: merged, pastedTextFiles } = readNativeChatComposerDraft(scopeKey)
        updateHold({
          scopeKey,
          shown: held ? held.shown : previous.text,
          merged,
          pastedTextFiles,
          base: held?.base ?? previous,
          additions: [...(held?.additions ?? []), input]
        })
      }),
    [isComposing, scopeKey, updateHold]
  )

  const setDraft = useCallback(
    (next: string | ((previous: string) => string), options?: DraftWriteOptions) => {
      const held = holdRef.current?.scopeKey === scopeKey ? holdRef.current : null
      const previous = held ? held.shown : readNativeChatDraftCache(scopeKey)
      const resolved = typeof next === 'function' ? next(previous) : next
      if (held) {
        const current = readNativeChatComposerDraft(scopeKey)
        // A typed candidate can equal the stored merge without including the return.
        if (
          current.text === held.merged &&
          (resolved === held.shown || (!options?.fromEditor && resolved === held.merged))
        ) {
          if (resolved !== held.shown) {
            updateHold({ ...held, shown: resolved })
          }
          return
        }
        const base =
          current.text === resolved
            ? current
            : {
                ...held.base,
                text: resolved,
                images: current.images,
                pastedTextFiles: current.pastedTextFiles,
                document: held.base.text === resolved ? held.base.document : undefined
              }
        const restorePastes =
          held.pastedTextFiles && held.pastedTextFiles !== current.pastedTextFiles
        const merged = held.additions.reduce<NativeChatComposerDraft>(
          (draft, addition) => ({
            ...draft,
            ...(typeof addition === 'function'
              ? addition(draft)
              : addition.independent
                ? withIndependentNativeChatComposerDraft(draft, addition)
                : withNativeChatComposerDraftAddition(draft, addition))
          }),
          restorePastes
            ? { ...base, pastedTextFiles: { ...held.pastedTextFiles, ...current.pastedTextFiles } }
            : base
        )
        updateHold({ ...held, shown: resolved, merged: merged.text })
        // A blank editor transaction starts an immediate deletion, so resave the return now.
        updateNativeChatComposerDraft(scopeKey, merged, resolved === '' ? 'immediate' : 'deferred')
      } else {
        writeNativeChatDraftCache(scopeKey, resolved, options)
      }
    },
    [scopeKey, updateHold]
  )

  const flushDraftAppends = useCallback(() => {
    if (holdRef.current?.scopeKey === scopeKey) {
      updateHold(null)
    }
  }, [scopeKey, updateHold])

  const shownHold = hold?.scopeKey === scopeKey ? hold : null
  return { draft: shownHold ? shownHold.shown : stored, setDraft, flushDraftAppends }
}
