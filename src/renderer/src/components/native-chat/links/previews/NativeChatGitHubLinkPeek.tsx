import {
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { CircleCheck, CircleX, Clock } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { Button } from '@/components/ui/button'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { WorkItemStateBadge } from '@/components/github/work-item-state-badge'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { DiffLineCounts } from '@/components/right-sidebar/source-control/listing/diff-line-counts'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  parseGitHubIssueOrPRLink,
  type GitHubIssueOrPRLink
} from '../../../../../../shared/github/repositories/links'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostAuthorityKey } from '../../../../../../shared/execution-host/host-authority'
import {
  githubLinkPreviewKey,
  loadGitHubLinkPreview,
  loadRoutedGitHubLinkPreview,
  readGitHubLinkPreviewByKey,
  routedGitHubLinkPreviewKey,
  subscribeGitHubLinkPreview
} from './native-chat-github-link-preview'
import { githubLinkBelongsToRepo, githubLinkOnRepoHost } from './native-chat-github-repo'
import {
  NativeChatLinkPeekContext,
  type NativeChatLinkPeek as NativeChatLinkPeekValue
} from './native-chat-link-peek-context'
import { useNativeChatHoverPreview } from './use-native-chat-hover-preview'
import { LinkPeekRetryContext } from './link-peek-retry-context'
import { createGitHubPreviewRouteStore } from './native-chat-github-route-store'
import { loadBackgroundGitHubPreview } from './github-background-preview-admission'

const subscribeNothing = (): (() => void) => () => {}
const readNoRepo = (): null => null

const PR_CHECKS_STYLE = {
  success: { Icon: CircleCheck, tone: 'text-emerald-600 dark:text-emerald-300' },
  failure: { Icon: CircleX, tone: 'text-rose-600 dark:text-rose-300' },
  pending: { Icon: Clock, tone: 'text-amber-600 dark:text-amber-300' },
  cancelled: { Icon: CircleX, tone: 'text-muted-foreground' }
} as const

function PrChecksStatus({ item }: { item: GitHubWorkItem }): React.JSX.Element | null {
  const t = useTranslate()
  if (item.type !== 'pr' || (item.state !== 'open' && item.state !== 'draft')) {
    return null
  }
  const outcome = getProviderChecksOutcome(item.checksSummary, item.checksStatus)
  if (
    outcome !== 'success' &&
    outcome !== 'failure' &&
    outcome !== 'pending' &&
    outcome !== 'cancelled'
  ) {
    return null
  }
  const { Icon, tone } = PR_CHECKS_STYLE[outcome]
  const label =
    outcome === 'success'
      ? t('browser.newTab.checks.passing', 'Checks passing')
      : outcome === 'failure'
        ? t('browser.newTab.checks.failing', 'Checks failing')
        : outcome === 'pending'
          ? t('browser.newTab.checks.pending', 'Checks pending')
          : t('browser.newTab.checks.canceled', 'Checks canceled')
  return (
    <span className={`inline-flex max-w-full items-center gap-1 text-2xs font-medium ${tone}`}>
      <Icon className="size-3 shrink-0" aria-hidden />
      <span>{label}</span>
    </span>
  )
}

function PeekFooter({ item }: { item: GitHubWorkItem }): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      {item.author ? (
        <>
          <GitHubUserAvatar
            login={item.author}
            avatarUrl={item.authorAvatarUrl}
            className="size-4"
          />
          <span className="min-w-0 truncate">{item.author}</span>
          <span aria-hidden>·</span>
        </>
      ) : null}
      {item.updatedAt ? (
        <span className="shrink-0">
          {t('components.native-chat.githubPeek.updated', 'updated {{time}}', {
            time: formatRelativeTime(item.updatedAt, intlLocale)
          })}
        </span>
      ) : null}
      {item.type === 'pr' && (item.additions || item.deletions) ? (
        <>
          <span aria-hidden>·</span>
          <DiffLineCounts added={item.additions} removed={item.deletions} size="sm" />
        </>
      ) : null}
      {item.type === 'issue' && item.commentCount !== undefined ? (
        <>
          <span aria-hidden>·</span>
          <span className="shrink-0">
            {item.commentCount === 1
              ? t('components.native-chat.githubPeek.oneComment', '1 comment')
              : t('components.native-chat.githubPeek.comments', '{{count}} comments', {
                  count: item.commentCount
                })}
          </span>
        </>
      ) : null}
    </div>
  )
}

/** Which lookup answers a card: the chat repo's, or one routed through another repo on the chat's host. */
export type GitHubPeekSource =
  | { kind: 'repo'; repo: Repo }
  | { kind: 'routed'; authorityKey: HostAuthorityKey }

type PeekLookup = {
  key: string
  read: () => GitHubWorkItem | null
  load: () => Promise<GitHubWorkItem | null>
  subscribe: (listener: () => void) => () => void
}

function useGitHubPeekLookup(
  source: GitHubPeekSource | null,
  link: GitHubIssueOrPRLink | null
): PeekLookup | null {
  // Select the catalog itself so unrelated store updates don't rescan it for a route.
  const routeRepos = useAppStore((state) => (source?.kind === 'routed' ? state.repos : null))
  const route = useMemo(
    () =>
      source?.kind === 'routed' && link
        ? createGitHubPreviewRouteStore(routeRepos ?? [], source.authorityKey, link)
        : undefined,
    [source, link, routeRepos]
  )
  const routedRepo = useSyncExternalStore(
    route?.subscribe ?? subscribeNothing,
    route?.read ?? readNoRepo
  )
  return useMemo(() => {
    if (!source || !link) {
      return null
    }
    const key =
      source.kind === 'repo'
        ? githubLinkPreviewKey(source.repo, link)
        : routedGitHubLinkPreviewKey(source.authorityKey, link, routedRepo)
    return {
      key,
      read: () => readGitHubLinkPreviewByKey(key),
      subscribe: (listener) => subscribeGitHubLinkPreview(key, listener),
      load: () =>
        source.kind === 'repo'
          ? loadGitHubLinkPreview(source.repo, link)
          : loadRoutedGitHubLinkPreview(source.authorityKey, link, route)
    }
  }, [source, link, route, routedRepo])
}

/** A PR link's state as the card's shared cache knows it; `load` reads it once if the cache has
 *  no fresh answer, so a chip needs no hover to show its state. Same-key reads share one request. */
export function useGitHubLinkPeekPrState(
  href: string | null,
  load: boolean
): GitHubWorkItem['state'] | null {
  const peek = useContext(NativeChatLinkPeekContext)
  const target = useMemo(() => (href ? githubPeekTarget(peek, href) : null), [peek, href])
  const lookup = useGitHubPeekLookup(target?.source ?? null, target?.link ?? null)
  const state = useSyncExternalStore(lookup?.subscribe ?? subscribeNothing, () => {
    const item = lookup?.read()
    return item?.type === 'pr' ? item.state : null
  })
  useEffect(() => {
    if (!lookup || !load) {
      return
    }
    // Two lookups at a time; a chip that leaves the screen first drops its place in line. An open
    // answer is not polled: a hover, or the chip showing again after a minute, reads it again.
    const controller = new AbortController()
    loadBackgroundGitHubPreview(lookup.load, controller.signal).catch(() => null)
    return () => controller.abort()
  }, [lookup, load])
  return state
}

export function NativeChatGitHubPeekBody({
  source,
  link,
  otherRepoFallback,
  failedFallback
}: {
  source: GitHubPeekSource
  link: GitHubIssueOrPRLink
  /** Shown above the failure line when the lookup fails, in place of `otherRepoFallback`: what the
   *  caller still knows for sure (its title), never a state the failure leaves unconfirmed. */
  failedFallback?: ReactNode
  /** For a link to another repo, which an older host or a repo the sign-in can't read leaves
   *  unanswered: what such a link showed before, kept until its details arrive, and never a failure.
   *  Null shows just the name until then. Undefined for the chat repo's own links. */
  otherRepoFallback?: ReactNode
}): ReactNode {
  const lookup = useGitHubPeekLookup(source, link)
  return lookup ? (
    <GitHubPeekContent
      key={lookup.key}
      lookup={lookup}
      link={link}
      otherRepoFallback={otherRepoFallback}
      failedFallback={failedFallback}
    />
  ) : null
}

function GitHubPeekContent({
  lookup,
  link,
  otherRepoFallback,
  failedFallback
}: {
  lookup: PeekLookup
  link: GitHubIssueOrPRLink
  otherRepoFallback?: ReactNode
  failedFallback?: ReactNode
}): ReactNode {
  const t = useTranslate()
  const { state, retry } = useNativeChatHoverPreview(lookup.key, lookup.read, lookup.load)
  const retryKey = useContext(LinkPeekRetryContext)
  // A retry keeps the failed card's layout until it answers: the card must not shrink or lose its
  // focused Retry from under the pointer or the key that asked, or another link's card takes over.
  const [retrying, setRetrying] = useState(false)
  if (retrying && state.status !== 'loading') {
    setRetrying(false)
  }
  const pendingRetry = retrying && state.status === 'loading'
  const startRetry = () => {
    setRetrying(true)
    retry()
  }
  const reportRetry = useEffectEvent((status: typeof state.status, pending: boolean) =>
    retryKey?.report(
      status === 'failed'
        ? { status: 'failed', retry: startRetry }
        : pending
          ? { status: 'retrying' }
          : { status: 'idle' }
    )
  )
  useEffect(() => {
    reportRetry(state.status, pendingRetry)
  }, [state.status, pendingRetry])
  useEffect(() => () => reportRetry('ready', false), [])
  const failed = (state.status === 'failed' || pendingRetry) && failedFallback !== undefined
  if (otherRepoFallback && state.status !== 'ready' && !failed) {
    return otherRepoFallback
  }
  const unavailable = (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      <span>{t('components.native-chat.githubPeek.unavailable', 'Preview unavailable.')}</span>
      {/* Still focusable while the retry runs, so focus stays put; a second press does nothing. */}
      <Button
        variant={pendingRetry ? 'link-muted' : 'link'}
        size="xs"
        aria-disabled={pendingRetry || undefined}
        aria-busy={pendingRetry || undefined}
        onClick={pendingRetry ? undefined : startRetry}
      >
        {t('components.native-chat.githubPeek.retry', 'Retry')}
      </Button>
      {/* The link announces the key with the failure; this shows it. */}
      {retryKey ? (
        <kbd
          aria-hidden
          className="rounded border border-border px-1 font-mono text-3xs text-muted-foreground"
        >
          {retryKey.key.toUpperCase()}
        </kbd>
      ) : null}
    </div>
  )
  return (
    <div className="flex flex-col gap-1.5">
      {/* Known from the URL, so the card has a header before the lookup answers. Rows wrap rather
          than clip in a window too narrow for the card's usual width. */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <div className="flex min-w-[min(9rem,100%)] flex-1 items-center gap-1.5">
          <GitHubIcon className="size-3.5 shrink-0" aria-hidden />
          {/* Cut to fit, whole on hover. */}
          <span className="min-w-0 truncate" title={`${link.slug.owner}/${link.slug.repo}`}>
            {link.slug.owner}/{link.slug.repo}
          </span>
          <span className="shrink-0 font-mono">#{link.number}</span>
        </div>
        {state.status === 'ready' ? (
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <PrChecksStatus item={state.value} />
            <WorkItemStateBadge
              item={state.value}
              closedIssue="neutral"
              className="h-4.5 px-1.5 text-2xs"
            />
          </div>
        ) : null}
      </div>
      {state.status === 'ready' ? (
        <>
          <div className="line-clamp-2 text-sm font-semibold text-foreground">
            {state.value.title}
          </div>
          {state.value.type === 'issue' && state.value.labels.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {state.value.labels.slice(0, 4).map((label) => (
                <span
                  key={label}
                  title={label}
                  className="max-w-full truncate rounded-full border border-border px-1.5 text-3xs text-muted-foreground"
                >
                  {label}
                </span>
              ))}
            </div>
          ) : null}
          <PeekFooter item={state.value} />
        </>
      ) : failed ? (
        <>
          {failedFallback}
          {unavailable}
        </>
      ) : otherRepoFallback !== undefined ? null : state.status === 'loading' && !pendingRetry ? (
        <div aria-hidden className="flex flex-col gap-1.5 motion-safe:animate-pulse">
          <div className="h-3.5 w-11/12 rounded bg-muted" />
          <div className="h-3.5 w-1/2 rounded bg-muted" />
          <div className="mt-0.5 h-3 w-1/3 rounded bg-muted" />
        </div>
      ) : (
        unavailable
      )}
    </div>
  )
}

/** Whether `NativeChatLinkPeek` shows a GitHub card for `href` under this context: the same test it runs,
 *  for a caller that must drop its own tooltip when the card shows. */
export function hasGitHubLinkPeek(peek: NativeChatLinkPeekValue, href: string): boolean {
  return githubPeekTarget(peek, href) !== null
}

/** Where a card for `href` asks: the chat's repo for links on its host, else a repo routed on the
 *  chat's host; null when no card shows. */
export function githubPeekTarget(
  { githubRepo, githubRoutingAuthorityKey }: NativeChatLinkPeekValue,
  href: string
): { source: GitHubPeekSource; link: GitHubIssueOrPRLink; ownRepo: boolean } | null {
  const link = (githubRepo || githubRoutingAuthorityKey) && parseGitHubIssueOrPRLink(href)
  if (!link) {
    return null
  }
  if (githubRepo && githubLinkOnRepoHost(githubRepo, link.slug)) {
    return {
      source: { kind: 'repo', repo: githubRepo.repo },
      link,
      ownRepo: githubLinkBelongsToRepo(githubRepo, link.slug)
    }
  }
  return githubRoutingAuthorityKey
    ? { source: { kind: 'routed', authorityKey: githubRoutingAuthorityKey }, link, ownRepo: false }
    : null
}
