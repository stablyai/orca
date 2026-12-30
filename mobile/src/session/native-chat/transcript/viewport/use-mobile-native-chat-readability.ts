import { useEffect, useState } from 'react'
import { getRepoIdFromWorktreeId } from '../../../../../../src/shared/worktree/id'
import { readAcrossReconnect } from '../../../../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  nativeChatRepoListRead,
  type MobileRuntimeRepoSummary
} from '../../../agent-launch/mobile-runtime-repo-operations'
import { isFloatingWorkspaceWorktreeId } from '../../../floating-workspace'
import { resumeFolderWorkspaceListRead } from '../../../../agent-history/mobile-agent-history-operations'
import { isMobileFolderNativeChatReadable } from '../../conversation/mobile-native-chat-eligibility'
import { isNativeChatTranscriptLocalReadable } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-transcript-readability'

type ReadabilityState = {
  client: RpcClient | null
  worktreeId: string
  readable: boolean
}

export function useMobileNativeChatReadability(
  client: RpcClient | null,
  worktreeId: string
): boolean {
  const isFloatingWorkspace = isFloatingWorkspaceWorktreeId(worktreeId)
  const [state, setState] = useState<ReadabilityState>({
    client: null,
    worktreeId: '',
    readable: false
  })
  useEffect(() => {
    if (isFloatingWorkspace) {
      return
    }
    if (!client) {
      setState({ client, worktreeId, readable: false })
      return
    }
    const reading = new AbortController()
    const { signal } = reading
    if (worktreeId.startsWith('folder:')) {
      void readAcrossReconnect(client, () => resumeFolderWorkspaceListRead.request(client), signal)
        .then((response) => {
          if (signal.aborted) {
            return
          }
          const result = resumeFolderWorkspaceListRead.interpret(response)
          setState({
            client,
            worktreeId,
            readable: result.accepted && isMobileFolderNativeChatReadable(result.value, worktreeId)
          })
        })
        .catch(() => {
          if (!signal.aborted) {
            setState({ client, worktreeId, readable: false })
          }
        })
      return () => reading.abort()
    }
    void readAcrossReconnect(
      client,
      () => nativeChatRepoListRead.request(client, { deferInlineIcons: true }),
      signal
    )
      .then((response) => {
        if (signal.aborted) {
          return
        }
        const accepted = nativeChatRepoListRead.interpret(response)
        const repos: MobileRuntimeRepoSummary[] = accepted.accepted ? accepted.value : []
        const repoId = getRepoIdFromWorktreeId(worktreeId)
        const repo = repos.find((candidate) => candidate.id === repoId)
        setState({
          client,
          worktreeId,
          readable: repo ? isNativeChatTranscriptLocalReadable(repo.connectionId ?? null) : false
        })
      })
      .catch(() => {
        if (!signal.aborted) {
          setState({ client, worktreeId, readable: false })
        }
      })
    return () => reading.abort()
  }, [client, isFloatingWorkspace, worktreeId])
  if (isFloatingWorkspace) {
    return true
  }
  // Route reuse precedes effect completion; never expose the prior repo’s verdict under a new scope.
  return state.client === client && state.worktreeId === worktreeId ? state.readable : false
}
