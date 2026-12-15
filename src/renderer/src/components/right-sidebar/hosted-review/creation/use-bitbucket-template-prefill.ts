import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { PullRequestFieldRevisions } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import type {
  HostedReviewCreationEligibility,
  HostedReviewProvider
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function useBitbucketTemplatePrefill({
  open,
  initializedKey,
  provider,
  useTemplate,
  repoId,
  repoPath,
  target,
  worktreePath,
  branch,
  body,
  fieldRevisionsRef,
  setBody
}: {
  open: boolean
  initializedKey: string | null
  provider?: HostedReviewProvider
  useTemplate: boolean
  repoId: string
  repoPath: string
  target: RuntimeClientTarget | null
  worktreePath: string
  branch: string
  body: string
  fieldRevisionsRef: RefObject<PullRequestFieldRevisions>
  setBody: Dispatch<SetStateAction<string>>
}): void {
  useEffect(() => {
    if (
      !open ||
      !initializedKey ||
      !target ||
      !repoId ||
      provider !== 'bitbucket' ||
      !useTemplate ||
      body.trim() ||
      fieldRevisionsRef.current.body !== 0
    ) {
      return
    }
    let cancelled = false
    const request =
      target.kind === 'environment'
        ? callRuntimeRpc<HostedReviewCreationEligibility>(
            target,
            'hostedReview.getCreationEligibility',
            {
              repo: repoId,
              worktree: `path:${worktreePath}`,
              branch,
              useTemplate: true,
              body
            }
          )
        : window.api.hostedReview.getCreationEligibility({
            repoPath,
            repoId,
            worktreePath,
            branch,
            useTemplate: true,
            body
          })
    void request
      .then((result) => {
        const templateBody = result.body
        if (!cancelled && result.provider === 'bitbucket' && templateBody) {
          setBody((current) =>
            !current.trim() && fieldRevisionsRef.current.body === 0 ? templateBody : current
          )
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [
    open,
    initializedKey,
    provider,
    useTemplate,
    repoId,
    repoPath,
    target,
    worktreePath,
    branch,
    body,
    fieldRevisionsRef,
    setBody
  ])
}
