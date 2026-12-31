import { useCallback, useState } from 'react'
import type { GitPushLease, GitPushTarget } from '#shared/worktree/types'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../git/git-status-reply-schema'
import { formatBranchLabel } from '../changes/mobile-source-control-screen-state'

export type GitStep = { method: string; params?: Record<string, unknown> }

type ForcePushQuestion = {
  /** The remote branch it replaces. */
  destination: string
  commitsFirst: boolean
  checkout: string | undefined
  resolve: (confirmed: boolean) => void
}

export function forcePushDestination(
  status: MobileGitStatusResult | null,
  t: Translate,
  params?: { pushTarget?: GitPushTarget; pushLease?: GitPushLease }
): string {
  const target = params?.pushTarget
  return target
    ? `${target.remoteName}/${target.branchName}`
    : (params?.pushLease?.upstreamName ??
        status?.upstreamStatus?.upstreamName ??
        formatBranchLabel(status?.branch, status?.head, t))
}

export function forcePushConfirmCopy(
  destination: string,
  commitsFirst: boolean,
  t: Translate
): { title: string; message: string; confirmLabel: string } {
  return {
    title: t('sourceControl.forcePushConfirm.title', 'Force push to {{branch}}?', {
      branch: destination
    }),
    message: t(
      'sourceControl.forcePushConfirm.message',
      'This replaces what’s on the remote with your commits. Commits others pushed there can be lost.'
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
      const push = steps.find(
        ({ method, params }) => method === 'git.push' && params?.forceWithLease
      )
      if (!push) {
        return true
      }
      return await new Promise((resolve) =>
        setQuestion({
          destination: forcePushDestination(status, t, push.params),
          commitsFirst,
          checkout: status?.branch,
          resolve
        })
      )
    },
    [status, t]
  )
  const answerForcePush = (confirmed: boolean) => {
    // Another branch may be checked out by now, and the push takes whichever is.
    forcePushQuestion?.resolve(confirmed && status?.branch === forcePushQuestion.checkout)
    setQuestion(null)
  }
  return { forcePushQuestion, confirmForcePush, answerForcePush }
}
