import { Bell, BellOff, Crown } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useBotRowDetails } from '@/components/bots/BotHoverDetails'
import { BotRowLineText } from '@/components/bots/BotRowActivityLine'
import { BotRowMenuFooter, BotRowMenuItems } from '@/components/bots/BotRowContextMenu'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping
} from '@/components/bots/bot-avatar-status-badge'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import type { GentBotEntry } from './use-gent-bot-entries'
import { selectGentBot, setGentLeadBot } from './gent-bots-state'
import { gentBotRole } from './gent-bot-role'
import { GentBotFace } from './GentBotFace'
import { useGentBotShapeState } from './use-gent-bot-shape-state'
import { useGentBotShape } from './gent-bot-faces'

/** One bot in the Gent list: face with its state, "Name · Role", then its newest line. The lead
 *  bot is a big face with its name, pinned above the rows as Grok Bot pins its head bot. */
export function GentBotRow({
  entry,
  selected,
  lead = false
}: {
  entry: GentBotEntry
  selected: boolean
  lead?: boolean
}): React.JSX.Element {
  const { bot, home } = entry
  const details = useBotRowDetails(bot, home)
  const { workspaceId, status, offline, description, line, limit, now } = details
  const unread = home.isUnread && !offline
  const working = !offline && status === 'working'
  const badgeStatus = offline || working ? null : status
  const badge = {
    status: badgeStatus,
    sleeping: useBotAvatarBadgeSleeping(workspaceId, badgeStatus)
  }
  // A shape acts out working itself, so it needs no working pill.
  const shape = useGentBotShape(bot) !== null
  const shapeState = useGentBotShapeState(workspaceId, {
    shape,
    unread,
    quiet: offline || bot.paused
  })
  const role = gentBotRole(description)
  // With no line of its own the preview shows the description, so the role would only repeat it.
  const headingRole = line || limit || offline ? role : null
  const setWorkspaceUnreadByUser = useAppStore((s) => s.setWorkspaceUnreadByUser)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          className={cn(lead ? 'gent-bot-lead' : 'gent-bot-row')}
          title={lead ? [bot.name, role].filter(Boolean).join(' · ') : undefined}
          data-selected={selected ? '' : undefined}
          data-unread={unread ? '' : undefined}
          data-dimmed={bot.paused || offline ? '' : undefined}
          aria-current={selected ? 'true' : undefined}
          onClick={() => selectGentBot(entry.key)}
        >
          <span className="gent-bot-face">
            <span className="flex" style={working ? undefined : botAvatarBadgeCutout(badge)}>
              <GentBotFace
                bot={bot}
                state={shapeState}
                size="large"
                followPointer={lead}
                hoverRow=".gent-bot-row"
                className="gent-bot-avatar"
              />
            </span>
            {working ? shape ? null : <GentWorkingPill /> : <BotAvatarStatusBadge {...badge} />}
          </span>
          {lead ? (
            <span className="gent-bot-lead-name">{bot.name}</span>
          ) : (
            <span className="gent-bot-copy">
              <span className="gent-bot-heading">
                <span className="gent-bot-name">{bot.name}</span>
                {headingRole ? <span className="gent-bot-role"> · {headingRole}</span> : null}
              </span>
              <span className="gent-bot-preview">
                <BotRowLineText
                  line={line}
                  limit={limit}
                  fallback={description}
                  now={now}
                  disconnected={offline}
                />
              </span>
            </span>
          )}
          {unread ? <span className="gent-bot-unread" role="img" aria-label="Unread" /> : null}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {lead ? (
          <ContextMenuSeparator />
        ) : (
          <>
            <ContextMenuItem onSelect={() => setGentLeadBot(entry.key)}>
              <Crown className="size-3.5" />
              Make lead bot
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <BotRowMenuItems bot={bot} home={home} offline={offline} />
        <ContextMenuItem
          disabled={offline}
          onSelect={() => setWorkspaceUnreadByUser(workspaceId, !unread, bot.hostId)}
        >
          {unread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
          {unread ? 'Mark Read' : 'Mark Unread'}
        </ContextMenuItem>
        <BotRowMenuFooter bot={bot} offline={offline} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

function GentWorkingPill(): React.JSX.Element {
  return (
    <span className="gent-bot-working" role="img" aria-label="Working">
      <i />
      <i />
      <i />
    </span>
  )
}
