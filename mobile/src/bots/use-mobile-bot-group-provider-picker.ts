import { useEffect, useMemo } from 'react'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import { remoteMemberKey } from '../../../src/shared/bots/bot-group-mentions'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { structuredAgentSessionHostSupport } from '../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useMobileChatProviderPicker } from '../session/native-chat/input/session-options/use-mobile-chat-provider-picker'
import type { MobileNativeChatSessionOptionsController } from '../session/native-chat/input/session-options/use-mobile-native-chat-session-options'
import { useMobileChatProviderCopy } from '../session/native-chat/transcript/MobileNativeChatDivider'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useWorkspaceServer } from '../worktree/execution-hosts/workspace-server'
import { useHostBotsEntry } from './host-bot-store'
import type { PhoneBot } from './host-bots-operations'
import { hostBotsKey, readHostBots } from './host-bots-read'
import { resolveMobileBotGroupProviderTarget } from './mobile-bot-group-provider-target'
import type { MobileBotGroupSession } from './MobileBotGroupTurns'

const REMOTE_GROUP_OPTION_CONTROLLER: MobileNativeChatSessionOptionsController = {
  snapshot: [],
  pendingId: null,
  setOption: async () => false,
  invokeAction: async () => false,
  recordCommand: () => {}
}

export function useMobileBotGroupProviderPicker({
  client,
  hostId,
  connected,
  group,
  bots,
  sessions,
  readers,
  recipientId
}: {
  client: RpcClient
  hostId: string
  connected: boolean
  group: BotGroup | undefined
  bots: readonly PhoneBot[]
  sessions: ReadonlyMap<string, MobileBotGroupSession>
  readers: readonly { sessionId: string; agent: string }[]
  recipientId: string | null
}) {
  const t = useMobileTranslation()
  const hostCapabilities = useHostProtocolGates().hostCapabilities ?? []
  const selectProvider = structuredAgentSessionHostSupport(hostCapabilities).selectProvider === true
  const selectedMember = group?.members.find((member) => member.botId === recipientId)
  const selectedBot = selectedMember
    ? bots.find((bot) => bot.id === selectedMember.botId)
    : undefined
  const selectedSession = selectedMember ? sessions.get(selectedMember.sessionId) : undefined
  const selectedRemoteMember =
    recipientId && !selectedMember
      ? group?.remoteMembers?.find((member) => remoteMemberKey(member) === recipientId)
      : undefined
  const remoteExecutionHostId: ExecutionHostId | undefined = selectedRemoteMember
    ? `runtime:${selectedRemoteMember.environmentId}`
    : undefined
  const { server: remoteServer } = useWorkspaceServer({
    client: remoteExecutionHostId ? client : null,
    connState: connected ? 'connected' : 'disconnected',
    desktopCapabilities: hostCapabilities,
    executionHost: remoteExecutionHostId
  })
  const remoteClient = remoteServer?.state === 'connected' ? remoteServer.client : null
  const remoteCapabilities =
    remoteServer?.state === 'connected' ? remoteServer.gates.hostCapabilities : null
  const remoteBotsKey = remoteExecutionHostId ? hostBotsKey(hostId, remoteExecutionHostId) : null
  const remoteBotsEntry = useHostBotsEntry(remoteBotsKey)
  useEffect(() => {
    if (remoteClient && remoteBotsKey && !remoteBotsEntry) {
      void readHostBots(remoteClient, remoteBotsKey)
    }
  }, [remoteClient, remoteBotsKey, remoteBotsEntry])
  const remoteBot =
    selectedRemoteMember && remoteClient
      ? remoteBotsEntry?.bots.find((bot) => bot.id === selectedRemoteMember.botId)
      : undefined
  const readerAgent = readers.find((turn) => turn.sessionId === selectedMember?.sessionId)?.agent
  const target = resolveMobileBotGroupProviderTarget({
    client,
    selectProvider,
    selectedMember,
    selectedBot,
    selectedSessionAgent: selectedSession?.activeAgent,
    readerAgent,
    remoteExecutionHostId,
    remoteClient,
    remoteCapabilities,
    remoteBot
  })
  const pickerTarget = useMemo(
    () =>
      target?.executionHost
        ? { executionHost: target.executionHost, hostCapabilities: target.hostCapabilities }
        : undefined,
    [target?.executionHost, target?.hostCapabilities]
  )
  const providerPicker = useMobileChatProviderPicker(
    target?.client ?? null,
    target?.sessionId ?? null,
    target?.worktreeId ?? '',
    hostId,
    pickerTarget
  )
  const activeAgent = selectedRemoteMember
    ? (providerPicker?.active ?? remoteBot?.agent ?? null)
    : (providerPicker?.active ??
      selectedSession?.activeAgent ??
      readerAgent ??
      selectedBot?.agent ??
      null)
  const agentSwitchCopy = useMobileChatProviderCopy(activeAgent, providerPicker?.selection?.agent)
  const groupOptionController = useMemo<MobileNativeChatSessionOptionsController | null>(
    () =>
      selectedSession
        ? {
            snapshot: selectedSession.optionSnapshot,
            optionPickerRequest: selectedSession.optionPickerRequest,
            optionSurface: selectedSession.optionSurface,
            conversationCommands: selectedSession.conversationCommands,
            compactInstructions: selectedSession.compactInstructions,
            pendingId: selectedSession.pendingOptionId,
            appliesOnAttach: selectedSession.appliesOnAttach,
            heldPick: selectedSession.heldPick,
            setOption: selectedSession.setStructuredOption,
            invokeAction: selectedSession.invokeStructuredOption,
            recordCommand: () => {}
          }
        : null,
    [selectedSession]
  )
  const optionController =
    groupOptionController ?? (providerPicker ? REMOTE_GROUP_OPTION_CONTROLLER : null)
  const composerSessionOptions = useMemo(
    () =>
      optionController
        ? {
            controller: optionController,
            isWorking: selectedSession?.isWorking ?? false,
            providerPicker,
            activeAgent
          }
        : null,
    [optionController, selectedSession?.isWorking, providerPicker, activeAgent]
  )
  return {
    pending: agentSwitchCopy.pending,
    composerProps: {
      agent: activeAgent,
      sessionOptions: composerSessionOptions,
      placeholder:
        agentSwitchCopy.placeholder ??
        t('bots.groups.composerPlaceholder', 'Message the group, @ to mention a bot')
    }
  }
}
