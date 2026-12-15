// Derives live Antigravity subagent and Swarm member visibility for a Bot chat row.

import { useCallback, useMemo, useState } from 'react'
import { openNativeChatSubagent } from '@/components/native-chat/subagents/native-chat-open-subagent'
import type { SwarmBoardTab } from '@/components/native-chat/swarm/SwarmBoardSheet'
import {
  useSwarmBoardState,
  type UseSwarmBoardStateResult
} from '@/components/native-chat/swarm/use-swarm-board-state'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botTarget } from '@/lib/bot-hosts'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type {
  SwarmMember,
  SwarmTarget
} from '../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { openBotSession } from './bot-session-open'

export type BotSwarmMemberItem = {
  id: string
  name: string
  conversationId: string
  model?: string
  state: 'working' | 'waiting' | 'idle' | 'done'
  activity?: string
  isActive: boolean
  fromSwarm: boolean
}

export type BotChatSwarmData = {
  sessionId: string
  paneKey: string
  target: SwarmTarget | null
  swarmState: UseSwarmBoardStateResult
  members: BotSwarmMemberItem[]
  activeCount: number
  hasSwarm: boolean
  hasActivity: boolean
}

function isDisplayableSwarmMember(member: SwarmMember): boolean {
  return (
    member.role !== 'coordinator' &&
    member.name !== 'coordinator' &&
    !member.roleWorker &&
    !member.narrator &&
    !member.killed &&
    member.status !== 'killed'
  )
}

function mapSwarmMember(member: SwarmMember): BotSwarmMemberItem {
  const isWaiting = member.approvalPending === true
  const isWorking = member.status === 'working'
  const state: BotSwarmMemberItem['state'] = isWaiting
    ? 'waiting'
    : isWorking
      ? 'working'
      : member.status === 'waiting'
        ? 'idle'
        : 'done'
  return {
    id: member.conversationId || member.name,
    name: member.name,
    conversationId: member.conversationId,
    ...(member.model ? { model: member.model } : {}),
    state,
    ...(member.activity ? { activity: member.activity } : {}),
    isActive: isWorking || isWaiting,
    fromSwarm: true
  }
}

function mapChildWorkView(child: AgentChildWorkView): BotSwarmMemberItem {
  const isWaiting = child.state === 'waiting' || child.state === 'blocked'
  const isWorking = child.state === 'working'
  const activity = child.operation
    ? child.operation.input
      ? `${child.operation.toolName}: ${child.operation.input}`
      : child.operation.toolName
    : child.lastMessage
  return {
    id: child.providerId ?? child.id,
    name: child.name ?? child.description ?? child.agentType ?? child.id,
    conversationId: child.providerId ?? child.id,
    ...(child.model ? { model: child.model } : {}),
    state: isWaiting ? 'waiting' : isWorking ? 'working' : 'idle',
    ...(activity ? { activity } : {}),
    isActive: isWorking || isWaiting,
    fromSwarm: false
  }
}

export function useBotChatSwarm(
  bot: Pick<Bot, 'agent' | 'chatAgent' | 'hostId'>,
  chat: Pick<BotChatTreeChat, 'chatId' | 'liveSessionId' | 'closed'>,
  enabled = true
): BotChatSwarmData {
  const sessionId = chat.liveSessionId ?? chat.chatId
  const paneKey = chatPaneKey(sessionId)
  const entry = useAppStoreKey('agentStatusByPaneKey', (map) => map.get(paneKey))
  const entryChildren = entry?.children
  const isAntigravity =
    enabled &&
    !chat.closed &&
    (bot.agent === 'antigravity' ||
      bot.chatAgent === 'antigravity' ||
      entry?.agentType === 'antigravity')

  const runtimeTarget = botTarget(bot)
  const target = useMemo<SwarmTarget | null>(
    () => (isAntigravity ? { kind: 'session', sessionId } : null),
    [isAntigravity, sessionId]
  )
  const swarmState = useSwarmBoardState({ target, enabled: isAntigravity, runtimeTarget })
  const hasSwarm = swarmState.hasSwarm
  const snapshot = swarmState.snapshot

  const members = useMemo<BotSwarmMemberItem[]>(() => {
    if (!isAntigravity) {
      return []
    }
    if (hasSwarm && snapshot) {
      return snapshot.members.filter(isDisplayableSwarmMember).map(mapSwarmMember)
    }
    if (entryChildren && entryChildren.length > 0) {
      return entryChildren
        .filter((child) => child.kind === 'agent' && child.membership === 'live')
        .map(mapChildWorkView)
    }
    return []
  }, [isAntigravity, hasSwarm, snapshot, entryChildren])

  const activeCount = useMemo(() => members.filter((member) => member.isActive).length, [members])

  return {
    sessionId,
    paneKey,
    target,
    swarmState,
    members,
    activeCount,
    hasSwarm: isAntigravity && swarmState.hasSwarm,
    hasActivity: isAntigravity && (swarmState.hasSwarm || members.length > 0)
  }
}

export function useBotChatSwarmControls(
  bot: Bot,
  chat: Pick<BotChatTreeChat, 'chatId' | 'liveSessionId' | 'closed'>,
  options: { enabled?: boolean; workspaceId?: string } = {}
) {
  const swarm = useBotChatSwarm(bot, chat, options.enabled ?? true)
  const [boardState, setBoardState] = useState<{
    open: boolean
    tab?: SwarmBoardTab
    memberName?: string | null
  }>({ open: false })

  const openBoard = useCallback(() => {
    setBoardState({ open: true, tab: 'overview', memberName: null })
  }, [])

  const closeBoard = useCallback(() => {
    setBoardState({ open: false })
  }, [])

  const inspectMember = useCallback(
    (member: BotSwarmMemberItem) => {
      if (swarm.hasSwarm) {
        setBoardState({ open: true, tab: 'members', memberName: member.name })
        return
      }
      openBotSession(bot, chat.chatId, options.workspaceId)
      if (member.conversationId) {
        openNativeChatSubagent(swarm.paneKey, member.conversationId)
      }
    },
    [bot, chat.chatId, options.workspaceId, swarm.hasSwarm, swarm.paneKey]
  )

  return {
    swarm,
    boardOpen: boardState.open,
    boardTab: boardState.tab,
    boardMemberName: boardState.memberName ?? null,
    openBoard,
    closeBoard,
    inspectMember
  }
}
