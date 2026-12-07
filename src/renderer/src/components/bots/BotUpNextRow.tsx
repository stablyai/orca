// A suggestion's row in a bot's Suggestions: an item row's shape with its reason under the title, and
// the one line it becomes once started or dismissed.
import { useId } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { suggestionLinkLabel, type Suggestion } from '../../../../shared/bots/bot-look-around'
import { GitHubIcon } from '../icons/GitHubIcon'
import { LinearIcon } from '../icons/LinearIcon'
import { SlackIcon } from '../icons/SlackIcon'
import { BotRowHoverCard } from './BotPanelRow'
import type { SuggestionLine } from './bot-up-next-lines'

const SOURCE_ICONS = { slack: SlackIcon, linear: LinearIcon, github: GitHubIcon } as const

// Dismiss lies over the title's end on hover or focus (the fade hides the text under it), left of
// Start so Start never moves. Without hover it shows beside Start, and the title keeps clear of both.
const DISMISS_CLASS_NAME =
  'relative flex can-hover:bg-accent can-hover:opacity-0 can-hover:transition-opacity can-hover:before:absolute can-hover:before:inset-y-0 can-hover:before:right-full can-hover:before:w-4 can-hover:before:bg-linear-to-r can-hover:before:from-transparent can-hover:before:to-accent group-hover/upnext:opacity-100 group-has-[:focus-visible]/upnext:opacity-100'

// Start and Undo rest off the row's accent, where the variant's disabled fill would read as a pill.
const OFF_ACCENT_DISABLED = 'disabled:bg-transparent disabled:hover:bg-transparent'

export function UpNextRow({
  bot,
  item,
  unseen,
  offline,
  onStart,
  onDismiss
}: {
  bot: Bot
  item: Suggestion
  unseen: boolean
  /** The panel's fieldset already disables Start and Dismiss; this says why. */
  offline: boolean
  onStart: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = item.source ? SOURCE_ICONS[item.source] : null
  const link = item.link
  const id = useId()
  const offlineId = offline ? `${id}-offline` : undefined
  const offlineText = t('bots.upNext.hostOffline', '{{bot}}’s computer is offline', {
    bot: bot.name
  })
  const start = t('bots.upNext.start', 'Start')
  const actions = (
    // Disabled buttons take no pointer, so the group under them takes it and says why.
    <span className={cn('flex items-center', offline && 'cursor-not-allowed')}>
      <span className={DISMISS_CLASS_NAME}>
        <Button
          variant="ghost-on-accent"
          size="icon-xs"
          disabled={offline}
          aria-label={t('bots.upNext.dismissNamed', 'Dismiss: {{title}}', { title: item.title })}
          aria-describedby={offlineId}
          onClick={onDismiss}
        >
          <X />
        </Button>
      </span>
      <Button
        variant="ghost-on-accent"
        size="xs"
        className={cn('px-1.5 text-foreground', OFF_ACCENT_DISABLED)}
        disabled={offline}
        aria-label={t('bots.upNext.startNamed', 'Start: {{title}}', { title: item.title })}
        aria-describedby={offlineId}
        onClick={onStart}
      >
        {start}
      </Button>
    </span>
  )
  return (
    <div
      data-suggestion={item.id}
      className="group/upnext relative flex w-full min-w-0 items-start rounded-sm hover:bg-accent has-focus-visible:bg-accent has-[>button:focus-visible]:ring-1 has-[>button:focus-visible]:ring-ring"
    >
      <BotRowHoverCard
        card={
          <>
            <p className="font-medium">{item.title}</p>
            <p className="mt-1 text-muted-foreground">{item.why}</p>
            {link ? (
              <p className="mt-1.5 text-muted-foreground">{suggestionLinkLabel(link)}</p>
            ) : null}
          </>
        }
      >
        <button
          type="button"
          className={cn(
            'flex min-w-0 flex-1 items-start gap-2 px-2 py-1 text-left focus-visible:outline-none',
            link ? 'cursor-pointer' : 'cursor-default'
          )}
          aria-labelledby={`${id}-title`}
          aria-describedby={[`${id}-why`, link && `${id}-link`, offlineId]
            .filter(Boolean)
            .join(' ')}
          aria-disabled={link ? undefined : true}
          onClick={
            link
              ? (event) =>
                  openAppHttpLink(link, {
                    worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
                    event
                  })
              : undefined
          }
        >
          {/* The slot stays without a source so every title in the panel starts at one edge. */}
          <span className="flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground">
            {Icon ? <Icon className="size-3.5" /> : null}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2 @max-[300px]:items-start">
              <span
                id={`${id}-title`}
                className="min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground @max-[300px]:line-clamp-2 @max-[300px]:[overflow-wrap:anywhere] @max-[300px]:whitespace-normal"
              >
                {item.title}
              </span>
              {unseen ? (
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full bg-foreground @max-[300px]:mt-[7px] @max-[300px]:self-start"
                />
              ) : null}
              {/* Start lies over this copy of its label, so the title is cut before it in every language. */}
              <span
                aria-hidden
                className="invisible pl-6 text-xs font-medium whitespace-nowrap can-hover:pl-0"
              >
                {start}
              </span>
            </span>
            <span
              id={`${id}-why`}
              className="line-clamp-2 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere] @max-[300px]:line-clamp-1"
            >
              {item.why}
            </span>
          </span>
        </button>
      </BotRowHoverCard>
      {link ? (
        <span id={`${id}-link`} hidden>
          {suggestionLinkLabel(link)}
        </span>
      ) : null}
      <span className="absolute top-0.5 right-0.5 flex items-center">
        {offline ? (
          <Tooltip>
            <TooltipTrigger asChild>{actions}</TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {offlineText}
            </TooltipContent>
          </Tooltip>
        ) : (
          actions
        )}
        {offline ? (
          <span id={offlineId} className="sr-only">
            {offlineText}
          </span>
        ) : null}
      </span>
    </div>
  )
}

/** A started or dismissed suggestion until the owner leaves the rows: one line, so the next row's
 *  Start never comes under the pointer. */
export function UpNextLine({
  item,
  kind,
  onUndo
}: {
  item: Suggestion
  kind: SuggestionLine
  onUndo: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-suggestion={item.id} className="flex h-7 min-w-0 items-center gap-2 px-2">
      <span className="w-4 shrink-0" />
      <span role="status" className="text-xs text-muted-foreground">
        {kind === 'drafted'
          ? t('bots.upNext.drafted', 'Drafted')
          : t('bots.upNext.dismissed', 'Dismissed')}
      </span>
      {kind === 'dismissed' ? (
        <Button
          variant="ghost-on-accent"
          size="xs"
          className={cn('px-1.5', OFF_ACCENT_DISABLED)}
          aria-label={t('bots.upNext.undoNamed', 'Undo dismiss: {{title}}', { title: item.title })}
          onClick={onUndo}
        >
          {t('bots.upNext.undo', 'Undo')}
        </Button>
      ) : null}
    </div>
  )
}
