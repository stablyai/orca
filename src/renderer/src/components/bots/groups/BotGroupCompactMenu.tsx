import { Minimize2, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { Bot } from '#shared/bot-types'
import type { BotGroup, BotGroupMessage } from '#shared/bots/groups/bot-group'
import { botGroupPostReach } from '#shared/bots/groups/bot-group-post-reach'
import { botGroupMentionToken } from '#shared/bots/groups/bot-group-reply-address'
import { BotAvatar } from '../avatars/BotAvatar'
import type { BotGroupSession } from './BotGroupSessionReader'

type Props = {
  group: BotGroup
  bots: readonly Bot[]
  sessions: ReadonlyMap<string, BotGroupSession>
  post: (text: string, ids: string[]) => Promise<BotGroupMessage | null>
  disabled: boolean
}

export function canCompactGroup(group: BotGroup, commands?: readonly string[]): boolean {
  return group.members.length > 0 && commands?.includes('compact') === true
}

export function BotGroupCompactMenu(props: Props): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.groups.compactMenu', 'Compact context')
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={label}
              disabled={props.disabled}
            >
              <Minimize2 aria-hidden className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        className="w-64 max-w-[calc(100vw-1rem)]"
      >
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <CompactItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function CompactItems({ group, bots, sessions, post, disabled }: Props): React.JSX.Element {
  const t = useTranslate()
  useHostStructuredAgentsVersion()
  const agents = useRuntimeStatusesViewSelector((statuses) =>
    readHostStructuredAgents(group.hostId, statuses)
  )
  const commandFor = (targets: readonly Bot[], broadcast = false) => {
    const address = broadcast
      ? '@everyone '
      : targets.map((bot) => botGroupMentionToken(bot.name)).join('')
    const text = `${address}/compact`
    const ids = targets.map((bot) => bot.id)
    try {
      botGroupPostReach(text, 0, group, bots, ids)
      return { text, ids }
    } catch {
      // The host checks the same IDs again before reserving turns.
      return null
    }
  }
  const members = bots.map((bot) => {
    const seat = group.members.find((member) => member.botId === bot.id)
    const session = seat && sessions.get(seat.sessionId)
    const command = commandFor([bot])
    const supports =
      session?.conversationCommands?.includes('compact') ??
      agents?.find((agent) => agent.agent === session?.agent)?.capabilities.compact
    let reason: string | undefined
    if (
      !command ||
      bot.paused ||
      session?.status !== 'ready' ||
      !session.readCurrent ||
      supports === undefined
    ) {
      reason = t('bots.groups.compactUnavailable', 'Unavailable')
    } else if (!supports) {
      reason = t('bots.groups.compactUnsupported', 'Unsupported')
    } else if (
      session.isWorking ||
      session.sendOut ||
      session.prompts.length ||
      session.asyncQuestion ||
      session.queuedMessages.cards.length
    ) {
      reason = t('bots.groups.compactBusy', 'Busy')
    }
    const usage = session?.contextUsage
    return { bot, command, reason, usage }
  })
  // A paired member has no seat on the room host. Address only the seats it actually owns.
  const mixed = Boolean(group.remoteMembers?.length)
  const available = members.filter(({ reason }) => !reason).map(({ bot }) => bot)
  const everyone = !mixed && available.length === group.members.length
  const all = available.length ? commandFor(available, everyone) : null
  const send = (command: ReturnType<typeof commandFor>) => () => {
    if (command && !disabled) {
      void post(command.text, command.ids)
    }
  }
  return (
    <>
      {members.map(({ bot, command, reason, usage }) => (
        <DropdownMenuItem
          key={bot.id}
          textValue={bot.name}
          disabled={disabled || Boolean(reason)}
          onSelect={send(reason ? null : command)}
        >
          <BotAvatar bot={bot} className="size-5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{bot.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {reason ??
              (usage ? `${usage.estimated ? '≈' : ''}${Math.round(usage.percentage)}%` : null)}
          </span>
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={disabled || !all} onSelect={send(all)}>
        <Users />
        {everyone
          ? t('bots.groups.compactAll', 'Compact all members')
          : mixed
            ? t('bots.groups.compactOnHost', 'Compact available members on this host')
            : t('bots.groups.compactAvailable', 'Compact available members')}
      </DropdownMenuItem>
    </>
  )
}
