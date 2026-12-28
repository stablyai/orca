import { useEffect, useEffectEvent } from 'react'
import type { ComposerFilled } from '@/hooks/composer-state/composer-choices'
import { areNativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-listing'
import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import type { ComposerModalData } from '../new-workspace/composer/composer-modal-data'
import { MAX_DRAFT_TITLE } from './start-page-title'

/** Tells the store what a page holds, so leaving it can keep the draft for New to bring back. */
export function useStartPageDraftReport({
  onDraftChange,
  title,
  repoId,
  projectGroupId,
  startsTerminal,
  restored,
  resume,
  readFilled
}: Omit<StartPageDraft, 'text' | 'resume'> & {
  onDraftChange: ((draft: StartPageDraft) => void) | undefined
  /** Blank drops the page once it is left. */
  title: string
  /** From the last run, which its task may still have to be read from. */
  restored: boolean
  /** Null outside the start page. */
  resume: ComposerModalData | null
  readFilled: () => ComposerFilled
}): void {
  const text = title.slice(0, MAX_DRAFT_TITLE)
  // As text, so only a changed choice reports again.
  const resumeText = text && JSON.stringify(resume)
  const report = useEffectEvent((): void => {
    if (!onDraftChange || !resume) {
      return
    }
    if (!text && restored && !areNativeChatComposerDraftsLoaded()) {
      return
    }
    const { autoFills, pullRequest } = readFilled()
    onDraftChange({
      text,
      repoId,
      projectGroupId,
      ...(startsTerminal ? { startsTerminal } : {}),
      resume: text
        ? {
            ...resume,
            initialGitHubWorkItem: pullRequest ?? undefined,
            resumed: resume.resumed && {
              ...resume.resumed,
              choices: { ...resume.resumed.choices, ...autoFills }
            }
          }
        : {}
    })
  })
  useEffect(() => report(), [text, repoId, projectGroupId, startsTerminal, resumeText])
}
