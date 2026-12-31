import { useEffect, useMemo, useRef, useState } from 'react'
import { hashMarkdownContent } from '#shared/editor/markdown/mobile-markdown-document'
import { withSourceStyle } from '../components/rich-markdown/source-style'
import {
  getDocumentEditDraftOffer,
  getDocumentEditDraftSnapshot,
  holdDocumentEditDraftOffer,
  loadDocumentEditDraft,
  onDocumentEditDraftAdopted,
  releaseDocumentEditDraft,
  saveDocumentEditDraft,
  type DocumentEditDraft,
  type MarkdownDraftLocation
} from './document-edit-draft-rows'
import { withOlderEditDraft } from './markdown-draft-index'

export type DocumentEditDraftOffer = DocumentEditDraft & {
  // False once the host's version differs from the one the edits were made against: they can only be copied then.
  baseMatches: boolean
}

type DraftState = {
  key: string | null
  phase: 'pending' | 'ready'
  // Edits saved before the page was killed, waiting for a decision; hidden while there is newer typing.
  offer: DocumentEditDraft | null
}

/** Whether the host's note is this draft, saved in the file's own spelling. */
async function savedInSourceStyle(draft: DocumentEditDraft, hostContent: string): Promise<boolean> {
  // The host still has the version these edits were typed over, so they never reached it.
  if (draft.baseHash === hashMarkdownContent(hostContent)) {
    return false
  }
  return (await withSourceStyle(hostContent, draft.content)) === hostContent
}

/**
 * Keeps an editable document's unsaved edits in its draft row, and offers back the ones a killed page left.
 * `base` is the host's content, or null while it is loading. A document that can't be edited only offers a copy.
 */
export function useDocumentEditDraft({
  draftKey,
  markdown,
  base,
  editable,
  live,
  onRestore
}: {
  draftKey: string | null
  markdown?: MarkdownDraftLocation
  base: string | null
  editable: boolean
  live: string
  onRestore: (content: string) => void
}) {
  const [state, setState] = useState<DraftState>({ key: draftKey, phase: 'pending', offer: null })
  // The reader is reused across tabs, so a new document starts over.
  if (state.key !== draftKey) {
    setState({ key: draftKey, phase: 'pending', offer: null })
  } else if (state.offer && state.offer.content === base) {
    // Saved by hand without Restore: the host now has these edits.
    setState({ ...state, offer: state.offer.older ?? null })
  }
  const hasNewEdits = base !== null && live !== base
  const baseHash = useMemo(() => (base === null ? null : hashMarkdownContent(base)), [base])
  const latest = useRef({ base, live, markdown, onRestore })
  useEffect(() => {
    latest.current = { base, live, markdown, onRestore }
  })

  // Typing reruns the decision below; the slow comparison is shared between those runs.
  const savedCheck = useRef<{ stored: string; host: string; saved: Promise<boolean> } | null>(null)
  const canDecide = draftKey !== null && base !== null && state.phase === 'pending'
  // Rerun on typing too, so a read the store dropped is retried.
  useEffect(() => {
    if (!canDecide || !draftKey) {
      return
    }
    let active = true
    void loadDocumentEditDraft(draftKey, latest.current.markdown).then(async (stored) => {
      if (!active || stored === undefined) {
        return
      }
      const checked = latest.current
      let savedAs: string | null = null
      if (stored && checked.markdown && checked.base !== null && stored.content !== checked.base) {
        // Tabs with the same words can be based on different versions.
        const key = JSON.stringify([stored.baseHash, stored.content])
        const host = checked.base
        if (savedCheck.current?.stored !== key || savedCheck.current.host !== host) {
          savedCheck.current = { stored: key, host, saved: savedInSourceStyle(stored, host) }
        }
        savedAs = (await savedCheck.current.saved) ? host : null
        if (!active) {
          return
        }
      }
      const { base: hostContent, live: shown, markdown: location } = latest.current
      const reachedHost =
        stored?.content === hostContent || (savedAs !== null && savedAs === hostContent)
      const held = getDocumentEditDraftOffer(draftKey)
      let offer = stored ?? held
      if (stored && (stored.content === shown || reachedHost)) {
        // The newest edits are on screen or reached the host, so only what they were typed over is left to offer.
        offer = held && held !== stored ? held : (stored.older ?? null)
      }
      if (reachedHost) {
        saveDocumentEditDraft(draftKey, offer, location)
      }
      holdDocumentEditDraftOffer(draftKey, offer)
      setState((current) =>
        current.key === draftKey && current.phase === 'pending'
          ? { key: draftKey, phase: 'ready', offer }
          : current
      )
    })
    return () => {
      active = false
    }
  }, [canDecide, draftKey, live])

  useEffect(
    () =>
      draftKey
        ? onDocumentEditDraftAdopted(draftKey, (before, now) => {
            const { base: hostContent, live: shown, onRestore: show } = latest.current
            // The very edits that were replaced are on screen, so what replaced them goes there.
            if (before?.content === shown && hostContent !== null) {
              if (now === null) {
                show(hostContent)
              } else if (now.baseHash === hashMarkdownContent(hostContent)) {
                show(now.content)
              }
            }
            setState({ key: draftKey, phase: 'pending', offer: null })
          })
        : undefined,
    [draftKey]
  )

  // A document left clean lets its row go once nothing is pending.
  useEffect(() => (draftKey ? () => releaseDocumentEditDraft(draftKey) : undefined), [draftKey])

  // The host can close a dirty Markdown tab before its draft finishes loading.
  const shouldPersist = editable || (markdown !== undefined && hasNewEdits)
  useEffect(() => {
    if (
      state.key !== draftKey ||
      state.phase !== 'ready' ||
      !shouldPersist ||
      !draftKey ||
      baseHash === null
    ) {
      return
    }
    holdDocumentEditDraftOffer(draftKey, state.offer)
    saveDocumentEditDraft(
      draftKey,
      live === base
        ? state.offer
        : withOlderEditDraft({ content: live, baseHash, savedAt: Date.now() }, state.offer),
      latest.current.markdown
    )
  }, [base, baseHash, draftKey, live, shouldPersist, state])

  const offer: DocumentEditDraftOffer | null =
    state.key === draftKey && state.offer && base !== null && !hasNewEdits
      ? {
          ...state.offer,
          baseMatches: editable && state.offer.baseHash === baseHash
        }
      : null

  return {
    offer,
    baseHash,
    ready: state.key === draftKey && state.phase === 'ready',
    restore: () => {
      if (draftKey && offer?.baseMatches) {
        const next = offer.older ?? null
        holdDocumentEditDraftOffer(draftKey, next)
        onRestore(offer.content)
        setState((current) => ({ ...current, offer: next }))
      }
    },
    discardOffer: () => {
      if (!draftKey || !offer) {
        return
      }
      const next = offer.older ?? null
      const saved = getDocumentEditDraftSnapshot(draftKey)
      holdDocumentEditDraftOffer(draftKey, next)
      if (saved) {
        saveDocumentEditDraft(
          draftKey,
          saved === state.offer ? next : withOlderEditDraft(saved, next),
          latest.current.markdown
        )
      }
      setState((current) => ({ ...current, offer: next }))
    }
  }
}
