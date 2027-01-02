import React, { useCallback } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ChatAgentMemory } from '#shared/diagnostics/process-stats-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { resourceChatName } from './resource-chat-name'
import { MetricPair, RESOURCE_ROW_CLS, ResourceRowLead } from './resource-usage-metrics'
import { isResourceSessionActivationKey } from '../session-actions/resource-session-navigation'

/** Resolves the execution host that owns a Resource Usage chat row (paired, unplaced paired, or local). */
export function resourceChatExecutionHostId(
  runtimeHostId: string | undefined,
  worktreeId: string,
  unplaced?: true
): string {
  if (runtimeHostId) {
    return runtimeHostId
  }
  if (unplaced) {
    const separator = worktreeId.indexOf('|')
    const prefix = separator > 0 ? worktreeId.slice(0, separator) : ''
    if (parseExecutionHostId(prefix)?.kind === 'runtime') {
      return prefix
    }
  }
  return LOCAL_EXECUTION_HOST_ID
}

/** A workspace's chat rows; samples share each workspace's chat array, so unrelated updates skip them. */
export const ChatRows = React.memo(function ChatRows({
  chats,
  worktreeId,
  runtimeHostId,
  unplaced,
  level,
  onOpenChat
}: {
  chats: readonly ChatAgentMemory[]
  level: number
  worktreeId: string
  runtimeHostId?: string
  /** This window can't reach the workspace, so its chats are read-only. */
  unplaced?: true
  onOpenChat: (worktreeId: string, agentSessionId: string, runtimeHostId?: string) => void
}): React.JSX.Element {
  // Stable, so a chat whose values didn't change skips its render when another chat's do.
  const openChat = useCallback(
    (agentSessionId: string): void => onOpenChat(worktreeId, agentSessionId, runtimeHostId),
    [onOpenChat, worktreeId, runtimeHostId]
  )
  const open = unplaced ? undefined : openChat
  const executionHostId = resourceChatExecutionHostId(runtimeHostId, worktreeId, unplaced)
  return (
    <>
      {chats.map((chat) => (
        <ChatRow
          key={chat.agentSessionId}
          chat={chat}
          executionHostId={executionHostId}
          level={level}
          onOpen={open}
        />
      ))}
    </>
  )
})

/** A chat agent and the processes running under it; it stops from the chat, so the row has no kill action. */
const ChatRow = React.memo(function ChatRow({
  chat,
  executionHostId,
  level,
  onOpen
}: {
  chat: ChatAgentMemory
  executionHostId: string
  level: number
  /** Absent when this window can't reach the chat's workspace, so the row is read-only. */
  onOpen?: (agentSessionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const agentsVersion = useHostStructuredAgentsVersion()
  const open = onOpen ? (): void => onOpen(chat.agentSessionId) : undefined
  const name = recomputeOn([agentsVersion], () => resourceChatName(chat, executionHostId))
  const agentLabel = recomputeOn([agentsVersion], () =>
    structuredAgentLabel(chat.agent, executionHostId)
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className={cn(RESOURCE_ROW_CLS, open && 'cursor-pointer')}
          onClick={open}
          role={open ? 'button' : undefined}
          tabIndex={0}
          onKeyDown={
            open
              ? (e) => {
                  if (isResourceSessionActivationKey(e.key)) {
                    e.preventDefault()
                    open()
                  }
                }
              : undefined
          }
        >
          <ResourceRowLead
            level={level}
            icon={<AgentIcon agent={chat.agent} executionHostId={executionHostId} size={12} />}
          >
            <span className="min-w-0 flex-1 truncate">{name}</span>
          </ResourceRowLead>
          <MetricPair cpu={chat.cpu} memory={chat.memory} secondary />
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="z-[70] max-w-[320px]">
        {/* Why: truncated chat names need their full text; the second line says what the numbers cover. */}
        <div className="break-words font-medium">{name}</div>
        <div>
          {t(
            'resourceManager.chatRow.tooltip',
            '{{agent}} chat, including the processes running under it',
            { agent: agentLabel }
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  )
})

/** Agent processes no single chat owns, such as a server several chats share. */
export function SharedAgentProcessesRow({
  usage
}: {
  usage: { cpu: number; memory: number }
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className={RESOURCE_ROW_CLS}>
      <ResourceRowLead level={0}>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {t('resourceManager.sharedAgentProcesses', 'Shared agent processes')}
        </span>
      </ResourceRowLead>
      <MetricPair cpu={usage.cpu} memory={usage.memory} />
    </div>
  )
}

/** Embedded browser renderer processes separated from Orca's own app renderer. */
export function BrowserProcessesRow({
  usage
}: {
  usage: { cpu: number; memory: number }
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className={RESOURCE_ROW_CLS}>
      <ResourceRowLead level={0}>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {t('resourceManager.browserProcesses', 'Browser tabs')}
        </span>
      </ResourceRowLead>
      <MetricPair cpu={usage.cpu} memory={usage.memory} />
    </div>
  )
}
