import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { elementSelectionKey } from '../grab/browser-multi-selection'
import type { BrowserAnnotateToolSwitch } from '../palette/browser-annotate-tool-types'
import type { BrowserAnnotationDraft } from './pending-browser-annotation-card'
import { useCarriedAnnotationDraftKey } from './use-carried-annotation-draft-key'

/** Identifies the picked element across picks, so reopening its comment card restores what was typed. */
export const browserAnnotationDraftKey = elementSelectionKey

type InterruptedDraft = { draft: BrowserAnnotationDraft; targets: readonly string[]; url?: string }

// A replacement can reuse a selector. Compare the visible controls, ignoring layout.
function recoveryTarget(payload: BrowserGrabPayload): string {
  const { accessibility, attributes, textSnippet } = payload.target
  return JSON.stringify([
    elementSelectionKey(payload),
    payload.target.tagName,
    accessibility.role,
    accessibility.accessibleName,
    textSnippet,
    attributes.name,
    attributes.type,
    attributes.href
  ])
}

/** Keystrokes stay local to the card. Only its interrupted draft can outlive the mode. */
export function useBrowserAnnotationDrafts(
  toolSwitch: BrowserAnnotateToolSwitch | undefined,
  documentUrl: string | undefined,
  owner: string,
  pending: BrowserGrabPayload | null,
  selected: readonly BrowserGrabPayload[],
  pickerInterrupted: boolean
): {
  pendingDraftKey: string | null
  carryDraft: (key: string | null) => void
  get: (key: string | null) => BrowserAnnotationDraft | undefined
  set: (key: string, draft: BrowserAnnotationDraft) => void
  remove: (key: string) => void
} {
  const draftsRef = useRef(new Map<string, BrowserAnnotationDraft>())
  const recoveryRef = useRef<InterruptedDraft | null>(null)
  const hasDraft = useCallback((key: string): boolean => draftsRef.current.has(key), [])
  const { pendingDraftKey: openKey, carryDraft } = useCarriedAnnotationDraftKey(
    owner,
    toolSwitch?.activeTool === 'annotate',
    pending,
    selected,
    hasDraft
  )
  const targets = useMemo(
    () => (openKey && selected.length ? selected.map(recoveryTarget) : null),
    [openKey, selected]
  )
  const matches = useCallback(
    (saved: InterruptedDraft): boolean =>
      targets?.length === saved.targets.length &&
      targets.every((target, i) => target === saved.targets[i]),
    [targets]
  )
  const modeIsOn = toolSwitch?.activeTool != null
  const { drawOwner: documentId, leftByUserRef } = toolSwitch ?? {}
  const previousRef = useRef({ key: openKey, targets, documentUrl, documentId, modeIsOn })

  useEffect(() => {
    const card = previousRef.current
    const drafts = draftsRef.current
    const pageChanged = card.documentUrl !== documentUrl
    if (modeIsOn) {
      // A scroll spy can change the hash within a session. Only interrupted drafts need the exact URL.
      if (
        pageChanged &&
        !card.key &&
        card.documentUrl?.split('#')[0] !== documentUrl?.split('#')[0]
      ) {
        drafts.clear()
      }
      if (pageChanged) {
        recoveryRef.current = null
      }
    } else {
      // Another reload can interrupt the rearmed picker before the next pick.
      const interrupted = pickerInterrupted || card.documentId !== documentId
      if (pageChanged || leftByUserRef?.current) {
        recoveryRef.current = null
      } else if (card.modeIsOn && (card.key || !interrupted)) {
        const draft = card.key && drafts.get(card.key)
        recoveryRef.current =
          draft && card.targets ? { draft, targets: card.targets, url: documentUrl } : null
      }
      drafts.clear()
    }
    // An edit can arrive after a route change but before the page reports the old element gone.
    const sameCard = openKey !== null && card.key === openKey
    previousRef.current = {
      key: openKey,
      targets,
      documentUrl: sameCard ? card.documentUrl : documentUrl,
      documentId,
      modeIsOn
    }
  }, [documentUrl, documentId, leftByUserRef, modeIsOn, pickerInterrupted, openKey, targets])

  const set = useCallback(
    (key: string, draft: BrowserAnnotationDraft): void => {
      if (draft.comment.trim() || draft.imagePaths?.length) {
        draftsRef.current.set(key, draft)
        if (recoveryRef.current && matches(recoveryRef.current)) {
          recoveryRef.current = null
        }
      } else {
        draftsRef.current.delete(key)
      }
    },
    [matches]
  )
  const remove = useCallback(
    (key: string): void => {
      draftsRef.current.delete(key)
      const recovery = recoveryRef.current
      // Reopening preserves numbered order. Saving supersedes an earlier note on the same set.
      if (key === openKey && recovery && targets?.length === recovery.targets.length) {
        const saved = new Set(targets)
        if (recovery.targets.every((target) => saved.has(target))) {
          recoveryRef.current = null
        }
      }
    },
    [openKey, targets]
  )
  const get = useCallback(
    (key: string | null): BrowserAnnotationDraft | undefined => {
      if (key === null) {
        return undefined
      }
      const recovery = recoveryRef.current
      return (
        draftsRef.current.get(key) ??
        (recovery && recovery.url === documentUrl && matches(recovery) ? recovery.draft : undefined)
      )
    },
    [documentUrl, matches]
  )
  return { pendingDraftKey: openKey, carryDraft, get, set, remove }
}
