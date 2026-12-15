import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { GitHubRepositoryIdentity } from '../../../../../../shared/github/repositories/repository-identity'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { callGitHubTargetOperation } from '@/lib/work-items/github/github-work-item-target-request'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'

export function callSidebarGitHub<P extends Record<string, unknown>, T>(
  repo: Repo,
  method: string,
  params: P,
  localFn: (
    args: {
      repoPath: string
      repoId: string
      repoOwnerExecutionHostId: string
      ownerRepo?: GitHubRepositoryIdentity
    } & P
  ) => Promise<T>,
  opts?: { ownerRepo?: GitHubRepositoryIdentity | null; read?: boolean }
): Promise<T> {
  const hostId = getRepoExecutionHostId(repo)
  const host = parseRoutableExecutionHostId(hostId)
  if (!host) {
    return Promise.reject(new Error('Unresolved repository host'))
  }
  const base = { repoPath: repo.path, repoId: repo.id, repoOwnerExecutionHostId: hostId, ...params }
  return callGitHubTargetOperation<T>({
    target: runtimeTargetForOwnerEnvironment(host.kind === 'runtime' ? host.environmentId : null),
    ownerRepo: opts?.ownerRepo ?? undefined,
    method,
    params: { repo: repo.id, ...params },
    read: opts?.read,
    local: (exact) => localFn(exact.ownerRepo ? { ...base, ownerRepo: exact.ownerRepo } : base)
  })
}

export const copyText = (text: string, ok: string): void => {
  void window.api.ui.writeClipboardText(text).then(
    () => toast.success(ok),
    () => toast.error(translate('pullRequestSidebar.copyFailed', 'Could not copy'))
  )
}

export function usePullRequestSidebarDetails(
  repo: Repo | null,
  pr: PRInfo | null,
  visible: boolean
) {
  const slug = pr?.prRepo ? `${pr.prRepo.owner}/${pr.prRepo.repo}` : ''
  const prPrefix = repo && pr ? `${repo.id}:${slug}:${pr.number}:` : null
  const reqKey =
    visible && prPrefix ? `${prPrefix}${pr?.headSha ?? ''}:${pr?.updatedAt ?? ''}` : null
  const [st, setSt] = useState<{
    key: string | null
    details: GitHubWorkItemDetails | null
    error: string | null
  }>({
    key: null,
    details: null,
    error: null
  })
  const [nonce, setNonce] = useState(0)
  const same = Boolean(prPrefix && st.key?.startsWith(prPrefix))
  const details = same ? st.details : null
  const error = reqKey && st.key === reqKey && !details ? st.error : null
  const loading = Boolean(reqKey && !details && !error)
  const ref = useRef({ repo, pr, has: false })
  const fetched = useRef<string | null>(null)
  useEffect(() => {
    ref.current = { repo, pr, has: Boolean(details) }
  })

  useEffect(() => {
    const { repo: r, pr: p } = ref.current
    const tok = reqKey ? `${reqKey}#${nonce}` : null
    if (!reqKey || !prPrefix || !r || !p || fetched.current === tok) {
      return
    }
    let off = false
    const done = (next: GitHubWorkItemDetails | null, err: string | null) => {
      if (!off) {
        fetched.current = tok
        setSt((x) => {
          const kept = err && x.key?.startsWith(prPrefix) ? x.details : null
          return {
            key: reqKey,
            details: kept ?? next,
            error: kept ? null : err
          }
        })
      }
    }
    const q = { number: p.number, type: 'pr' as const }
    const o = { ownerRepo: p.prRepo, read: true }
    const fallbackErr = translate('pullRequestSidebar.couldNotLoadDetails', "Couldn't load details")
    void callSidebarGitHub(r, 'github.workItemDetails', q, window.api.gh.workItemDetails, o).then(
      (d) => (d ? done(d, null) : done(null, fallbackErr)),
      (e: unknown) => done(null, readIpcErrorDetail(e) ?? fallbackErr)
    )
    return () => {
      off = true
    }
  }, [reqKey, prPrefix, nonce])

  const reloadDetails = useCallback(() => {
    setSt((x) => (x.error ? { key: null, details: null, error: null } : x))
    setNonce((n) => n + 1)
  }, [])
  const setBody = useCallback((body: string, bodyImageUrls?: Record<string, string>) => {
    if (!ref.current.has) {
      return setNonce((n) => n + 1)
    }
    const patch = bodyImageUrls ? { body, bodyImageUrls } : { body }
    setSt((x) => (x.details ? { ...x, details: { ...x.details, ...patch } } : x))
  }, [])
  return { details, loading, error, reloadDetails, setBody }
}
