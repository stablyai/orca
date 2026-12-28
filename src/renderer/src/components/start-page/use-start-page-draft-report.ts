import { useEffect, useEffectEvent, useRef } from 'react'
import type { ComposerFilled } from '@/hooks/composer-state/composer-choices'
import { areNativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-listing'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import type { ComposerModalData } from '../new-workspace/composer/composer-modal-data'
import { MAX_DRAFT_TITLE } from './start-page-title'

// Resume data consists of immutable records and arrays. Skip shared subtrees.
function sameForm(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  ) {
    return false
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameForm(Reflect.get(a, key), Reflect.get(b, key)))
  )
}

/** Tells the store what a page holds, so leaving it can keep the draft for New to bring back. */
export function useStartPageDraftReport({
  draftScopeKey,
  onDraftChange,
  readTitle,
  readResume,
  repoId,
  projectGroupId,
  startsTerminal,
  restored,
  readFilled
}: Omit<StartPageDraft, 'text' | 'resume'> & {
  /** Null outside the start page. */
  draftScopeKey: string | null
  onDraftChange: ((draft: StartPageDraft) => void) | undefined
  /** Blank drops the page once it is left. */
  readTitle: (task: NativeChatComposerDraft) => string
  readResume: () => ComposerModalData
  /** From the last run, which its task may still have to be read from. */
  restored: boolean
  readFilled: () => ComposerFilled
}): void {
  const reported = useRef<{ draft: StartPageDraft; form: ComposerModalData | null } | null>(null)
  const report = useEffectEvent((typed: boolean): void => {
    if (!onDraftChange || !draftScopeKey) {
      return
    }
    const last = reported.current
    const text = readTitle(readNativeChatComposerDraft(draftScopeKey)).slice(0, MAX_DRAFT_TITLE)
    if (typed && last?.draft.text === text) {
      return
    }
    if (!text && restored && !areNativeChatComposerDraftsLoaded()) {
      return
    }
    if (typed && text && last?.draft.text) {
      // Typing leaves the form as it was last reported.
      reported.current = { ...last, draft: { ...last.draft, text } }
      onDraftChange(reported.current.draft)
      return
    }
    const resume = text ? readResume() : null
    if (
      last?.draft.text === text &&
      last.draft.repoId === repoId &&
      last.draft.projectGroupId === projectGroupId &&
      !!last.draft.startsTerminal === !!startsTerminal &&
      sameForm(last.form, resume)
    ) {
      return
    }
    const { autoFills, pullRequest, pullRequestRestored } = readFilled()
    const draft: StartPageDraft = {
      text,
      repoId,
      projectGroupId,
      ...(startsTerminal ? { startsTerminal } : {}),
      resume: resume
        ? {
            ...resume,
            initialGitHubWorkItem: (!pullRequestRestored && pullRequest) || undefined,
            resumed: resume.resumed && {
              ...resume.resumed,
              choices: { ...resume.resumed.choices, ...autoFills }
            }
          }
        : {}
    }
    reported.current = { draft, form: resume }
    onDraftChange(draft)
  })
  // The page renders for its form alone; what is typed in its box is followed here.
  useEffect(
    () =>
      draftScopeKey
        ? subscribeToNativeChatComposerDraft(draftScopeKey, () => report(true))
        : undefined,
    [draftScopeKey]
  )
  useEffect(() => report(false))
}
