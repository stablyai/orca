// Compact Antigravity Swarm badge, expandable member rows, and Swarm Board sheet portal for Bot chats.

import { createPortal } from 'react-dom'
import { Users } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { SwarmBoardSheet, type SwarmBoardTab } from '@/components/native-chat/swarm/SwarmBoardSheet'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotChatSwarmData, BotSwarmMemberItem } from './use-bot-chat-swarm'

function SwarmMemberDot({ state }: { state: BotSwarmMemberItem['state'] }): React.JSX.Element {
  if (state === 'working') {
    return <StatusIndicator status="working" showTooltip={false} />
  }
  if (state === 'waiting') {
    return <AgentStateDot state="waiting" size="sm" title={null} />
  }
  if (state === 'idle') {
    return <AgentStateDot state="idle" size="sm" title={null} />
  }
  return <AgentStateDot state="done" size="sm" title={null} />
}

export function BotChatSwarmBadge({
  swarm,
  compact = false,
  onOpenBoard
}: {
  swarm: BotChatSwarmData
  compact?: boolean
  onOpenBoard: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!swarm.hasActivity) {
    return null
  }
  const hasWaiting = swarm.members.some((member) => member.state === 'waiting')
  const badgeLabel =
    swarm.activeCount > 0
      ? t('components.bots.swarm.activeBadge', 'Swarm · {{count}} active', {
          count: swarm.activeCount
        })
      : t('components.bots.swarm.membersCount', '{{count}} members', {
          count: swarm.members.length
        })
  const openBoardLabel = t('components.bots.swarm.openBoard', 'Open Swarm Board')

  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1 tabular-nums',
          compact ? 'text-3xs' : 'text-2xs',
          hasWaiting ? 'text-agent-question-text' : 'text-muted-foreground'
        )}
      >
        {hasWaiting ? (
          <AgentStateDot state="waiting" size="sm" title={null} />
        ) : swarm.activeCount > 0 ? (
          <StatusIndicator status="working" showTooltip={false} />
        ) : null}
        <span className="whitespace-nowrap">{badgeLabel}</span>
      </span>
      {swarm.hasSwarm ? (
        <span className="relative inline-flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={openBoardLabel}
                onClick={(event) => {
                  event.stopPropagation()
                  onOpenBoard()
                }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <Users className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {openBoardLabel}
            </TooltipContent>
          </Tooltip>
        </span>
      ) : null}
    </span>
  )
}

export function BotChatSwarmMemberList({
  swarm,
  onInspectMember,
  onOpenBoard
}: {
  swarm: BotChatSwarmData
  onInspectMember: (member: BotSwarmMemberItem) => void
  onOpenBoard: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!swarm.hasActivity) {
    return null
  }
  const openBoardLabel = t('components.bots.swarm.openBoard', 'Open Swarm Board')

  return (
    <div className="flex flex-col gap-0.5 py-0.5">
      {swarm.members.map((member) => (
        <button
          key={member.id}
          type="button"
          aria-label={t('components.bots.swarm.inspectMember', 'Inspect {{name}}', {
            name: member.name
          })}
          className="flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 text-left text-2xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-1 focus-visible:ring-ring"
          onClick={(event) => {
            event.stopPropagation()
            onInspectMember(member)
          }}
        >
          <span className="flex size-3 shrink-0 items-center justify-center">
            <SwarmMemberDot state={member.state} />
          </span>
          <span className="min-w-0 truncate font-medium text-foreground">{member.name}</span>
          {member.activity ? (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{member.activity}</span>
          ) : (
            <span className="flex-1" />
          )}
          {member.model ? (
            <span className="max-w-20 shrink-0 truncate font-mono text-3xs text-muted-foreground">
              {member.model}
            </span>
          ) : null}
        </button>
      ))}
      {swarm.hasSwarm ? (
        <div className="flex items-center px-1 pt-0.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={(event) => {
              event.stopPropagation()
              onOpenBoard()
            }}
          >
            <Users className="size-3" />
            <span>{openBoardLabel}</span>
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function BotChatSwarmBoardPortal({
  swarm,
  open,
  initialTab,
  initialMemberName,
  onClose
}: {
  swarm: BotChatSwarmData
  open: boolean
  initialTab?: SwarmBoardTab
  initialMemberName?: string | null
  onClose: () => void
}): React.JSX.Element | null {
  if (!open || !swarm.target || !swarm.hasSwarm) {
    return null
  }
  return createPortal(
    <div className="fixed inset-0 z-50">
      <SwarmBoardSheet
        open={open}
        onClose={onClose}
        target={swarm.target}
        state={swarm.swarmState}
        initialTab={initialTab}
        initialMemberName={initialMemberName}
      />
    </div>,
    document.body,
    `bot-swarm-board-${swarm.sessionId}`
  )
}
