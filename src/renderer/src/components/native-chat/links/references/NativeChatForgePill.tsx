import { createElement, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { CircleCheck } from 'lucide-react'
import gitlabLogo from '@/assets/connector-brands/gitlab.svg'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { getWorkItemStateIcon } from '@/components/github/work-item-state-badge'
import { getStateLabel } from '@/components/github/work-item-state-presentation'
import { useSectionOnScreen } from '@/components/right-sidebar/source-control/panel/section-viewport-presence'
import { getTaskPageGitHubPRIconTone } from '@/components/task-page/github/listing/task-page-github-work-item-status'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoSlugCacheVersion,
  subscribeRepoSlugCache
} from '@/lib/workspace/catalog/repo-slug-cache'
import { parseGitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import {
  getClosedIssueReason,
  type GitHubWorkItem
} from '../../../../../../shared/github/work-items/work-item-types'
import { parseGitLabIssueOrMRLink } from '../../../../../../shared/new-workspace/gitlab-links'
import { NativeChatMarkdownCodeBlockContext } from '../../markdown/native-chat-markdown-code-block-context'
import {
  githubPeekTarget,
  useGitHubPeekLookup,
  useLinkPeekItem,
  type PeekLookup
} from '../previews/NativeChatGitHubLinkPeek'
import { useGitLabPeekLookup, type GitLabLink } from '../previews/native-chat-gitlab-link-preview'
import { readGitHubPreviewRouteRepo } from '../previews/native-chat-github-route-repo'
import { NativeChatLinkPeekContext } from '../previews/native-chat-link-peek-context'
import { linkText } from './native-chat-link-text'
import { NativeChatReferencePill } from './NativeChatReferencePill'

const FORGE_PATH = /\/(?:issues|pull|work_items|merge_requests)\/(?:incident\/)?\d/i
const WEB_ADDRESS = /^https?:\/\//i

type PillProps = { href: string; text: string; children: ReactNode }

/** A GitHub or GitLab issue, pull request or merge request link's words as a pill; any other link's
 *  words as they are. */
export function ForgeLinkLabel({
  href,
  node,
  isPill,
  words
}: {
  href?: string
  node?: Parameters<typeof linkText>[0]
  isPill: boolean
  words: ReactNode
}): ReactNode {
  const text = linkText(node)
  if (!isPill || !href || !text.trim() || !FORGE_PATH.test(href)) {
    return words
  }
  const gitlab = parseGitLabIssueOrMRLink(href)
  return gitlab ? (
    <GitLabPill link={gitlab} href={href} text={text}>
      {words}
    </GitLabPill>
  ) : (
    <GitHubPill href={href} text={text}>
      {words}
    </GitHubPill>
  )
}

function GitHubPill({ href, text, children }: PillProps): ReactNode {
  const peek = useContext(NativeChatLinkPeekContext)
  const link = useMemo(() => parseGitHubIssueOrPRLink(href), [href])
  const target = useMemo(() => githubPeekTarget(peek, href), [peek, href])
  // Another forge can use the same path, so any other host must be one a repo here has on GitHub.
  const isDotCom = link?.slug.host === 'github.com'
  const repos = useAppStoreKey('repos')
  // A repo's GitHub host is known once its slug resolves, which changes the cache, not `repos`.
  const slugCacheVersion = useSyncExternalStore(subscribeRepoSlugCache, getRepoSlugCacheVersion)
  const isKnownHost = useMemo(
    () =>
      isDotCom ||
      target?.source.kind === 'repo' ||
      (target?.source.kind === 'routed' &&
        slugCacheVersion >= 0 &&
        readGitHubPreviewRouteRepo(repos, target.source.authorityKey, target.link) !== null),
    [isDotCom, target, repos, slugCacheVersion]
  )
  const lookup = useGitHubPeekLookup(
    isKnownHost ? (target?.source ?? null) : null,
    target?.link ?? null
  )
  if (!link || !isKnownHost) {
    return children
  }
  return (
    <ForgePill
      lookup={lookup}
      icon={<GitHubIcon className="size-full" />}
      reference={`${link.slug.repo}#${link.number}`}
      href={href}
      text={text}
    >
      {children}
    </ForgePill>
  )
}

function GitLabPill({ link, href, text, children }: PillProps & { link: GitLabLink }): ReactNode {
  const { githubRoutingAuthorityKey } = useContext(NativeChatLinkPeekContext)
  const isMr = link.type === 'mr'
  const lookup = useGitLabPeekLookup(githubRoutingAuthorityKey, link)
  // Any server can use GitLab's paths: only gitlab.com and servers this host's projects use count.
  if (!lookup && link.slug.host.toLowerCase() !== 'gitlab.com') {
    return children
  }
  return (
    <ForgePill
      lookup={lookup}
      icon={<img src={gitlabLogo} alt="" className="size-full" />}
      reference={`${link.slug.path.split('/').at(-1)}${isMr ? '!' : '#'}${link.number}`}
      href={href}
      text={text}
    >
      {children}
    </ForgePill>
  )
}

function stateTone(item: GitHubWorkItem): string {
  if (item.type === 'pr') {
    return getTaskPageGitHubPRIconTone(item)
  }
  const reason = item.state === 'closed' ? getClosedIssueReason(item) : null
  // A finished issue reads as a merged pull request does; one dropped, as a draft.
  return getTaskPageGitHubPRIconTone({
    type: 'pr',
    state: item.state !== 'closed' ? 'open' : reason && reason !== 'completed' ? 'draft' : 'merged'
  })
}

function ForgePill({
  lookup,
  icon,
  reference,
  text,
  children
}: PillProps & {
  lookup: PeekLookup | null
  icon: ReactNode
  reference: string
}): React.JSX.Element {
  const t = useTranslate()
  const [ref, isOnScreen] = useSectionOnScreen('viewport')
  // A link still being written names other numbers on its way to the last one.
  const { growing } = useContext(NativeChatMarkdownCodeBlockContext)
  const item = useLinkPeekItem(lookup, isOnScreen && !growing)
  const StateIcon = item && (getWorkItemStateIcon(item) ?? CircleCheck)
  const isAddress = WEB_ADDRESS.test(text.trim())
  return (
    <NativeChatReferencePill
      ref={ref}
      icon={icon}
      state={
        item && StateIcon
          ? createElement(StateIcon, { className: cn('size-full', stateTone(item)) })
          : null
      }
      stateLabel={item && getStateLabel(item, t)}
      {...(isAddress ? { label: reference, source: text } : {})}
    >
      {children}
    </NativeChatReferencePill>
  )
}
