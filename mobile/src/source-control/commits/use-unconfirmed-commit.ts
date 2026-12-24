import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { hostQueryKey } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { gitStatusQuery } from '../changes/mobile-git-status-query'
import { fetchMobileGitHistory } from '../history/mobile-git-history'
import type {
  MobileCommitFailureRecovery,
  RecordMobileCommitFailure
} from './mobile-commit-failure-recovery'
import {
  isCommitReplyLost,
  readSentCommitMark,
  sentCommitLanded,
  sentCommitMark,
  unconfirmedCommitText,
  UnconfirmedCommitError
} from './unconfirmed-commit'

// Servers don't signal a commit that lands late, so the history is polled while its error shows.
const LANDED_POLL_MS = 5_000
const sentCommitLandedQuery = defineHostQuery<{ sent: string; head: string }, boolean>({
  family: 'git.sentCommitLanded',
  // A commit undone and sent again must not find the first one's answer.
  gcTime: 0,
  fetch: async (client, target, { sent }) =>
    sentCommitLanded(sent, (await fetchMobileGitHistory(client, target.worktree ?? '')).items)
})

type Params = {
  hostId: string
  client: RpcClient | null
  worktreeId: string
  head: string | undefined
  busy: boolean
  /** The sentCommitMark of a commit without a reply yet, kept beside the message; '' when none. */
  sentCommit: string
  setSentCommit: (mark: string) => void
  sendCommitRequest: (message: string) => Promise<unknown>
  commitFailure: MobileCommitFailureRecovery | null
  recordCommitFailure: RecordMobileCommitFailure
  actionError: string | null
  setActionError: Dispatch<SetStateAction<string | null>>
  setCommitMessage: Dispatch<SetStateAction<string>>
}

/** Sends commits; one whose reply was lost retires its message once it shows up in the history. */
export function useUnconfirmedCommit({
  hostId,
  client,
  worktreeId,
  head,
  busy,
  sentCommit,
  setSentCommit,
  sendCommitRequest,
  commitFailure,
  recordCommitFailure,
  actionError,
  setActionError,
  setCommitMessage
}: Params): (message: string) => Promise<unknown> {
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const queryClient = useQueryClient()
  const headMoved = !!head && head !== readSentCommitMark(sentCommit).head
  const { data: landed } = useHostQuery(
    sentCommitLandedQuery,
    { hostId, client },
    { exec, worktree: worktreeId },
    { sent: sentCommit, head: head ?? '' },
    {
      enabled: !busy && sentCommit !== '' && (headMoved || actionError !== null),
      refetchInterval: actionError === null ? undefined : LANDED_POLL_MS
    }
  )
  useEffect(() => {
    if (!landed || !sentCommit) {
      return
    }
    const { message } = readSentCommitMark(sentCommit)
    // A retry of the same commit can fail because the first one landed; any other failure stays.
    const retryError = commitFailure?.commitMessage === message ? commitFailure.error : null
    setSentCommit('')
    setCommitMessage((current) => (current.trim() === message ? '' : current))
    setActionError((current) =>
      current === unconfirmedCommitText() || current === retryError ? null : current
    )
    if (retryError !== null) {
      recordCommitFailure(null)
    }
    void queryClient.invalidateQueries({
      queryKey: hostQueryKey(hostId, gitStatusQuery.family, { exec, worktree: worktreeId }, {}),
      exact: true
    })
  }, [
    commitFailure,
    exec,
    hostId,
    landed,
    queryClient,
    recordCommitFailure,
    sentCommit,
    setActionError,
    setCommitMessage,
    setSentCommit,
    worktreeId
  ])

  return useCallback(
    async (message: string) => {
      if (head) {
        setSentCommit(sentCommitMark(head, message))
      }
      try {
        const result = await sendCommitRequest(message)
        setSentCommit('')
        return result
      } catch (error) {
        if (isCommitReplyLost(error)) {
          throw new UnconfirmedCommitError()
        }
        // An earlier commit may still be unconfirmed.
        setSentCommit(sentCommit)
        throw error
      }
    },
    [head, sendCommitRequest, sentCommit, setSentCommit]
  )
}
