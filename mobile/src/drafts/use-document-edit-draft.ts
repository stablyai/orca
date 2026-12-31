import { useEffect, useMemo, useRef, useState } from 'react'
import { hashMarkdownContent } from '../../../src/shared/editor/markdown/mobile-markdown-document'
import {
  getDocumentEditDraftOffer,
  getDocumentEditDraftSnapshot,
  holdDocumentEditDraftOffer,
  loadDocumentEditDraft,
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
  const latest = useRef({ base, live, markdown })
  useEffect(() => {
    latest.current = { base, live, markdown }
  })

  const canDecide = draftKey !== null && base !== null && state.phase === 'pending'
  // Rerun on typing too, so a read the store dropped is retried.
  useEffect(() => {
    if (!canDecide || !draftKey) {
      return
    }
    let active = true
    void loadDocumentEditDraft(draftKey, latest.current.markdown).then((stored) => {
      if (!active || stored === undefined) {
        return
      }
      const { base: hostContent, live: shown, markdown: location } = latest.current
      const held = getDocumentEditDraftOffer(draftKey)
      let offer = stored ?? held
      if (stored && (stored.content === shown || stored.content === hostContent)) {
        // The newest edits are on screen or reached the host, so only what they were typed over is left to offer.
        offer = held && held !== stored ? held : (stored.older ?? null)
      }
      if (stored?.content === hostContent) {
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
