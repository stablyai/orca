import { Copy, Ellipsis, Link, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { HostedReviewUnlinkMenuItem } from '@/components/source-control/HostedReviewUnlinkMenuItem'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

const SPIN = 'animate-spin motion-reduce:animate-none'

export type PullRequestLinkActions = {
  canUnlink: boolean
  canLinkAnother: boolean
  onUnlink: () => void
  onLinkAnother: () => void
}

/** Everything about the review besides its main button; the dots spin while it refreshes. */
export function PullRequestHeaderMenu({
  isGitLab,
  url,
  shortLabel,
  numberLabel,
  providerName,
  isRefreshing,
  onRefresh,
  links,
  boundary
}: {
  isGitLab: boolean
  url: string
  shortLabel: string
  numberLabel: string
  providerName: string
  isRefreshing: boolean
  onRefresh: () => void
  links: PullRequestLinkActions
  /** The panel the menu stays inside. */
  boundary: Element | null
}): React.JSX.Element {
  const t = useTranslate()
  const moreLabel = isGitLab
    ? t('auto.components.right.sidebar.ChecksPanel.gitlabMoreActions', 'More MR actions')
    : t('auto.components.right.sidebar.ChecksPanel.653c105ecc', 'More PR actions')
  const label = isRefreshing ? t('pullRequestSidebar.refreshing', 'Refreshing…') : moreLabel
  const copyLink = (): void =>
    void window.api.ui.writeClipboardText(url).then(
      () => toast.success(t('pullRequestSidebar.linkCopied', 'Link copied')),
      () => toast.error(t('pullRequestSidebar.copyLinkFailed', 'Could not copy link'))
    )
  const unlinkItem = (
    <HostedReviewUnlinkMenuItem
      reviewLabel={shortLabel}
      reviewIdentifier={numberLabel}
      providerLabel={providerName}
      disabled={!links.canUnlink}
      onSelect={links.onUnlink}
    />
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon-toolbar"
          variant="ghost-muted"
          aria-label={label}
          title={label}
        >
          {isRefreshing ? <RefreshCw className={SPIN} /> : <Ellipsis />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionBoundary={boundary}
        collisionPadding={4}
        className="w-max min-w-52 max-w-(--radix-dropdown-menu-content-available-width) [&_svg]:size-3.5"
      >
        <DropdownMenuItem disabled={isRefreshing} onSelect={onRefresh}>
          <RefreshCw className={isRefreshing ? SPIN : undefined} />
          {t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!url} onSelect={copyLink}>
          <Copy />
          {t('pullRequestSidebar.copyLink', 'Copy link')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {links.canUnlink ? (
          unlinkItem
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* The disabled row ignores the pointer, so its wrapper shows the reason. */}
              <span className="pointer-events-auto block">{unlinkItem}</span>
            </TooltipTrigger>
            <TooltipContent side="bottom" collisionBoundary={boundary} collisionPadding={4}>
              {t(
                'pullRequestSidebar.notLinked',
                "This {{review}} isn't linked to this workspace.",
                {
                  review: shortLabel
                }
              )}
            </TooltipContent>
          </Tooltip>
        )}
        {links.canLinkAnother && (
          <DropdownMenuItem onSelect={links.onLinkAnother}>
            <Link />
            {isGitLab
              ? t('auto.components.right.sidebar.ChecksPanel.gitlabLinkAnother', 'Link another MR')
              : t('auto.components.right.sidebar.ChecksPanel.07871c0589', 'Link another PR')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
