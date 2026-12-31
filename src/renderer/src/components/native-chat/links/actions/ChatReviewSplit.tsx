import {
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { LoaderCircle } from 'lucide-react'
import {
  getRepoExecutionHostId,
  isUnresolvedOwnerHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { authorityKey } from '#shared/execution-host/host-authority'
import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { PullRequestPageProps } from '@/components/pull-request-page/page-types'
import { useTranslate } from '@/i18n/use-translate'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { lookupReposBySlugFromCache } from '@/lib/workspace/catalog/repo-slug-cache'
import { resolveRepoSlug } from '@/lib/workspace/catalog/repo-slug-index'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  githubPreviewRepoIdentity,
  githubPreviewRouteCandidates
} from '../previews/native-chat-github-route-repo'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'

const PullRequestPage = lazy(() => import('@/components/pull-request-page/page/surface'))

// Reopening the same URL must not reset the page’s loaded PR state via a new labels array.
const unloadedLabels: string[] = []

type Review = Pick<
  PullRequestPageProps,
  'workItem' | 'repoPath' | 'sourceContext' | 'onClose' | 'browserActions'
>

type OpenReview = {
  page: Review
  scope: string
  repoIdentity: string
}

export function useChatPullRequest(
  context: NativeChatFileLinkContext | null,
  scopeKey: string,
  enabled: boolean,
  showActions: (request: LinkActionRequest | null) => void,
  hostId?: ExecutionHostId
) {
  const workspaceId = context?.worktreeId
  const runtime = context?.runtimeEnvironmentId
  const authority = useAppStoreFieldsWhen(
    enabled,
    workspaceOwnerKeys,
    (state) => {
      if (!workspaceId) {
        return null
      }
      const match = resolveOwner(state, { workspaceId, hostId })
      if (match.kind !== 'resolved') {
        return null
      }
      const { endpoint } = match.owner
      return (endpoint.kind === 'environment' ? endpoint.environmentId : null) === runtime
        ? authorityKey(match.owner)
        : null
    },
    null
  )
  const scope = JSON.stringify([scopeKey, authority])
  const [current, setCurrent] = useState<OpenReview | null>(null)
  const generation = useRef(0)
  const registered = useAppStoreKeyWhen(
    !!current,
    'repos',
    (repos) =>
      repos.some(
        (repo) =>
          current !== null &&
          repo.id === current.page.workItem?.repoId &&
          githubPreviewRepoIdentity(repo) === current.repoIdentity
      ),
    true
  )
  if (current && (current.scope !== scope || !registered)) {
    setCurrent(null)
  }
  const cancelPending = useCallback(() => {
    generation.current++
  }, [])
  useLayoutEffect(() => cancelPending, [cancelPending, scope])

  const requestActions = useCallback(
    (request: LinkActionRequest) => {
      const ticket = ++generation.current
      const url = request.destination
      if (
        !authority ||
        !workspaceId ||
        request.kind !== 'url' ||
        !/^https?:\/\/[^/?#@]+\/[^/?#]+\/[^/?#]+\/pull\/[1-9]\d*\/?$/.test(url)
      ) {
        return showActions(request)
      }
      const link = parseGitHubIssueOrPRLink(url)
      if (link?.type !== 'pr' || !Number.isSafeInteger(link.number)) {
        return showActions(request)
      }
      const candidates = githubPreviewRouteCandidates(useAppStore.getState().repos, authority)
      showActions(null)
      const { owner, repo: name, host } = link.slug
      const resolve = async (): Promise<void> => {
        // Resolve uncached origins before considering any fork's upstream.
        await Promise.all(candidates.map(resolveRepoSlug))
        if (generation.current !== ticket) {
          return
        }
        const exact = lookupReposBySlugFromCache(candidates, `${owner}/${name}`, host)
        const repo =
          exact.find((row) => row.id === getRepoIdFromWorktreeId(workspaceId)) ??
          (exact.length === 1 ? exact[0] : null)
        const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
        if (
          !repo ||
          !useAppStore.getState().repos.includes(repo) ||
          !sourceContext ||
          isUnresolvedOwnerHostId(sourceContext.hostId) ||
          sourceContext.hostId !== getRepoExecutionHostId(repo) ||
          sourceContext.repoId !== repo.id
        ) {
          showActions(request)
          return
        }
        const page: Review = {
          browserActions: [
            request.primary,
            ...(request.alternate ? [request.alternate] : []),
            ...(request.secondaryActions ?? [])
          ],
          repoPath: repo.path,
          sourceContext,
          workItem: {
            id: url,
            url,
            type: 'pr',
            number: link.number,
            prRepo: link.slug,
            repoId: repo.id,
            repoHostId: sourceContext.hostId,
            title: `#${link.number}`,
            state: 'open',
            author: null,
            labels: unloadedLabels,
            updatedAt: ''
          },
          onClose: () => {
            generation.current++
            setCurrent(null)
            request.restoreFocus()
          }
        }
        setCurrent({ page, scope, repoIdentity: githubPreviewRepoIdentity(repo) })
      }
      void resolve().catch(() => {
        if (generation.current === ticket) {
          showActions(request)
        }
      })
    },
    [authority, scope, showActions, workspaceId]
  )
  return { review: current?.page ?? null, requestActions, cancelPending }
}

export function ChatReviewSplit({
  review,
  children
}: {
  review: Review | null
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true })
  }, [review])
  return (
    <div className="@container flex h-full min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @4xl:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        {review && (
          <aside
            ref={panel}
            tabIndex={-1}
            className="min-h-0 min-w-0 basis-3/5 overflow-hidden border-t outline-none @4xl:border-t-0 @4xl:border-l"
            onKeyDown={(event) => {
              if (
                event.key === 'Escape' &&
                !event.defaultPrevented &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                event.stopPropagation()
                review.onClose()
              }
            }}
          >
            <Suspense fallback={<LoaderCircle className="m-4 size-4 animate-spin" />}>
              <PullRequestPage
                {...review}
                initialTab="files"
                backLabel={t('auto.components.ui.dialog.f26c4baeda', 'Close')}
              />
            </Suspense>
          </aside>
        )}
      </div>
    </div>
  )
}
