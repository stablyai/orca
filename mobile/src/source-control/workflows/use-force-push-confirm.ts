import { useCallback, useState } from 'react'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../git/git-status-reply-schema'
import { formatBranchLabel } from '../changes/mobile-source-control-screen-state'

export type GitStep = { method: string; params?: Record<string, unknown> }

type ForcePushQuestion = {
  branch: string
  commitsFirst: boolean
  asked: MobileGitStatusResult | null
  resolve: (confirmed: boolean) => void
}

/** An answer holds only while the push would still take the same branch to the same place. */
export function isSameForcePush(
  asked: MobileGitStatusResult | null,
  now: MobileGitStatusResult | null
): boolean {
  return (
    asked?.branch === now?.branch &&
    asked?.upstreamStatus?.upstreamName === now?.upstreamStatus?.upstreamName
  )
}

/** Names the branch, not a remote: only the host knows of a separate push remote. */
export function forcePushConfirmCopy(
  branch: string,
  commitsFirst: boolean,
  t: Translate
): { title: string; message: string; confirmLabel: string } {
  return {
    title: t('sourceControl.forcePushConfirm.title', 'Force push {{branch}}?', { branch }),
    message: t(
      'sourceControl.forcePushConfirm.message',
      'This replaces the branch on the remote with your commits. Commits others pushed there can be lost.'
    ),
    confirmLabel: commitsFirst
      ? t('sourceControl.commitDropdown.commitForcePush', 'Commit & force push')
      : t('sourceControl.remoteDropdown.forcePush', 'Force push')
  }
}

/** Every workflow asks here before its first step, so Cancel leaves even the commit undone. */
export function useForcePushConfirm(status: MobileGitStatusResult | null, t: Translate) {
  const [forcePushQuestion, setQuestion] = useState<ForcePushQuestion | null>(null)
  const confirmForcePush = useCallback(
    async (steps: readonly GitStep[], commitsFirst: boolean): Promise<boolean> => {
      if (!steps.some(({ method, params }) => method === 'git.push' && params?.forceWithLease)) {
        return true
      }
      return await new Promise((resolve) =>
        setQuestion({
          branch: formatBranchLabel(status?.branch, status?.head, t),
          commitsFirst,
          asked: status,
          resolve
        })
      )
    },
    [status, t]
  )
  const answerForcePush = (confirmed: boolean) => {
    forcePushQuestion?.resolve(confirmed && isSameForcePush(forcePushQuestion.asked, status))
    setQuestion(null)
  }
  return { forcePushQuestion, confirmForcePush, answerForcePush }
}
