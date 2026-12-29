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

export type DocumentEditDraftOffer = {
  content: string
  baseHash: string
  savedAt: number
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
    setState({ ...state, offer: null })
  }
  const hasNewEdits = editable && base !== null && live !== base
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
      let offer = stored && stored.content !== shown ? stored : null
      if (offer && offer.content === hostContent) {
        // The edits reached the host before the page went away.
        saveDocumentEditDraft(draftKey, null, location)
        offer = null
      }
      // Coming back to a tab with newer typing: the row holds that typing, the slot still holds the offer.
      offer ??= getDocumentEditDraftOffer(draftKey)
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

  useEffect(() => {
    if (
      state.key !== draftKey ||
      state.phase !== 'ready' ||
      !editable ||
      !draftKey ||
      baseHash === null
    ) {
      return
    }
    holdDocumentEditDraftOffer(draftKey, state.offer)
    saveDocumentEditDraft(
      draftKey,
      live === base ? state.offer : { content: live, baseHash, savedAt: Date.now() },
      latest.current.markdown
    )
  }, [base, baseHash, draftKey, editable, live, state])

  const offer: DocumentEditDraftOffer | null =
    state.key === draftKey && state.offer && base !== null && !hasNewEdits
      ? {
          content: state.offer.content,
          baseHash: state.offer.baseHash,
          savedAt: state.offer.savedAt,
          baseMatches: editable && state.offer.baseHash === baseHash
        }
      : null

  return {
    offer,
    baseHash,
    ready: state.key === draftKey && state.phase === 'ready',
    restore: () => {
      if (draftKey && offer?.baseMatches) {
        holdDocumentEditDraftOffer(draftKey, null)
        onRestore(offer.content)
        setState((current) => ({ ...current, offer: null }))
      }
    },
    discardOffer: () => {
      if (!draftKey || !offer) {
        return
      }
      holdDocumentEditDraftOffer(draftKey, null)
      if (getDocumentEditDraftSnapshot(draftKey) === state.offer) {
        saveDocumentEditDraft(draftKey, null, latest.current.markdown)
      }
      setState((current) => ({ ...current, offer: null }))
    }
  }
}
