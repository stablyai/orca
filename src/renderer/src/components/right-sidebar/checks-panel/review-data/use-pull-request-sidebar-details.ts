import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export function callSidebarGitHub<P extends Record<string, unknown>, T>(
  repo: Repo,
  method: string,
  params: P,
  localFn: (args: { repoPath: string; repoId: string } & P) => Promise<T>,
  rpcParams?: Record<string, unknown>
): Promise<T> {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'runtime'
    ? callRuntimeRpc<T>(
        { kind: 'environment', environmentId: host.environmentId },
        method,
        { repo: repo.id, ...(rpcParams ?? params) },
        { timeoutMs: 30_000 }
      )
    : localFn({ repoPath: repo.path, repoId: repo.id, ...params })
}

export const copyText = (text: string, ok: string, err: string): void => {
  void window.api.ui.writeClipboardText(text).then(
    () => toast.success(ok),
    () => toast.error(err)
  )
}

export function usePullRequestSidebarDetails(
  repo: Repo | null,
  pr: PRInfo | null,
  visible: boolean
) {
  const reqKey =
    visible && repo && pr
      ? `${repo.id}:${pr.number}:${pr.headSha ?? ''}:${pr.updatedAt ?? ''}`
      : null
  const [state, setState] = useState<{ key: string | null; details: GitHubWorkItemDetails | null }>(
    {
      key: null,
      details: null
    }
  )
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    if (!reqKey || !repo || !pr) {
      return
    }
    let cancelled = false
    void callSidebarGitHub(
      repo,
      'github.workItemDetails',
      { number: pr.number, type: 'pr' as const, ownerRepo: pr.prRepo ?? undefined },
      window.api.gh.workItemDetails,
      { number: pr.number, type: 'pr' }
    )
      .then((d) => !cancelled && setState({ key: reqKey, details: d ?? null }))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [reqKey, nonce, repo, pr])
  const reloadDetails = useCallback(() => setNonce((n) => n + 1), [])
  const setBody = useCallback(
    (body: string) => setState((p) => (p.details ? { ...p, details: { ...p.details, body } } : p)),
    []
  )
  const same = Boolean(repo && pr && state.key?.startsWith(`${repo.id}:${pr.number}:`))
  return {
    details: same ? state.details : null,
    loading: Boolean(reqKey && !same),
    reloadDetails,
    setBody
  }
}
