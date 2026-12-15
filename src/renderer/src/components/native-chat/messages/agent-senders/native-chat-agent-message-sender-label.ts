import {
  hasAgentSenderPublication,
  selectAgentSenderAssociation
} from '@/runtime/native-chat/agent-senders/agent-sender-associations'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { readHostBots, subscribeToBotCatalog, useBotsEnabled } from '@/lib/bot-catalog'
import {
  createSameHostBotIndexCache,
  isLocalBotSender,
  resolveSameHostSenderBot
} from '../../../../../../shared/agent-session/view/messages/agent-message-sender-bot'
import {
  useLeasedSenderSelector,
  useStableSenderTarget
} from './native-chat-agent-message-sender-source'
import {
  agentMessageSavedName,
  resolveAgentMessageSenderName
} from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { pairedLabelParts } from '../../../../../../shared/orchestration/mailbox/sender-address-name'
import {
  structuredChatTabBySessionId,
  structuredChatWorkspacesBySessionId
} from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { useStructuredChatNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionOwnerInputs,
  resolveStructuredAgentSessionOwner,
  executionHostIdForStructuredTarget
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import type { Bot } from '../../../../../../shared/bot-types'
import { normalizeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useCrossHostSenderBot } from './use-cross-host-sender-bot'

export function systemSenderDisplayLabel(address: string, t: Translate = translate): string | null {
  const { own, suffix } = pairedLabelParts(address)
  switch (own) {
    case 'orca:automations':
      return `${t('components.native-chat.agentMessage.automationsSender', 'Automations')}${suffix}`
    case 'orca:items':
      return `${t('components.native-chat.agentMessage.itemsSender', 'Items')}${suffix}`
    case 'orca:background-tasks':
      return `${t('components.native-chat.agentMessage.backgroundTasksSender', 'Background tasks')}${suffix}`
    case 'orca:side-chat':
      return `${t('components.native-chat.agentMessage.sideChatSender', 'Side chat')}${suffix}`
    default:
      return null
  }
}

export function unnamedSenderLabel(t: Translate = translate): string {
  return t('components.native-chat.agentMessage.unnamedSender', 'an agent')
}

const qualifiedTabs = new WeakMap<
  AppState['unifiedTabsByWorktree'],
  {
    inputs: unknown[]
    tabs: Map<string, Map<string | null, Tab>>
  }
>()
function qualifiedSenderTab(
  state: AppState,
  sessionId: string,
  host: string | null
): Tab | undefined {
  const source = state.unifiedTabsByWorktree
  const inputs = structuredAgentSessionOwnerInputs(state)
  let cached = qualifiedTabs.get(source)
  if (!cached || inputs.some((value, index) => value !== cached?.inputs[index])) {
    const tabs = new Map<string, Map<string | null, Tab>>()
    for (const bucket of Object.values(source)) {
      for (const tab of bucket) {
        if (tab.contentType !== 'agent-session') {
          continue
        }
        const owner = structuredAgentSessionOwnerForTab(state, tab)
        let byHost = tabs.get(tab.entityId)
        if (!byHost) {
          byHost = new Map()
          tabs.set(tab.entityId, byHost)
        }
        if (!byHost.has(owner)) {
          byHost.set(owner, tab)
        }
      }
    }
    cached = { inputs, tabs }
    qualifiedTabs.set(source, cached)
  }
  return cached.tabs.get(sessionId)?.get(host)
}

export function findAgentMessageSenderChatTab(
  state: AppState,
  sessionId: string,
  executionHostId: string | null
): Tab | undefined {
  const tabsByWorktree = state.unifiedTabsByWorktree
  for (const worktreeId of structuredChatWorkspacesBySessionId(tabsByWorktree, sessionId)) {
    const tab = structuredChatTabBySessionId(tabsByWorktree, worktreeId, sessionId)
    if (tab && structuredAgentSessionOwnerForTab(state, tab) === executionHostId) {
      return tab
    }
    // A workspace bucket can mirror identical session ids from two hosts.
    const qualified = tab && qualifiedSenderTab(state, sessionId, executionHostId)
    if (qualified) {
      return qualified
    }
  }
  return undefined
}

export function agentMessageSenderOwner(
  state: AppState,
  chatWorktreeId: string | null,
  target?: RuntimeClientTarget
): string | null {
  return target
    ? executionHostIdForStructuredTarget(target)
    : chatWorktreeId && getKnownExecutionHostIdForWorktree(state, chatWorktreeId)
      ? resolveStructuredAgentSessionOwner(state, chatWorktreeId)
      : null
}

type LabelSource = {
  startedChat?: boolean
  host: string | null
  tab?: Tab
  sessionId?: string
  worktreeId: string | null
}
const NO_ROWS: readonly [] = []

/** The chat a label names its sender by; the same object until its host, tab or session moves. */
function labelSourceSelector(
  party: AgentMessageSender['party'] | undefined,
  chatWorktreeId: string | null,
  target: RuntimeClientTarget | undefined,
  dispatchId: string | undefined
): (state: AppState) => LabelSource {
  const identity = party ? { party, name: null } : undefined
  const { address, orcaSessionId } = party ?? {}
  let previous: LabelSource = { host: null, worktreeId: null }
  return (state) => {
    const owner = agentMessageSenderOwner(state, chatWorktreeId, target)
    const association =
      owner && identity
        ? selectAgentSenderAssociation(state, owner, identity, dispatchId)
        : undefined
    const legacyTab =
      owner &&
      orcaSessionId &&
      address !== undefined &&
      !address.startsWith('dispatch:') &&
      !hasAgentSenderPublication(state, owner)
        ? findAgentMessageSenderChatTab(state, orcaSessionId, owner)
        : undefined
    const sessionId = association?.sessionId ?? legacyTab?.entityId
    const next = {
      host: association?.host ?? owner,
      startedChat: Boolean(
        dispatchId && association?.sessionId && association.identity === `dispatch:${dispatchId}`
      ),
      tab: association?.tab ?? legacyTab,
      sessionId,
      worktreeId: sessionId ? (association?.worktreeId ?? legacyTab?.worktreeId ?? null) : null
    }
    if (
      next.host !== previous.host ||
      next.startedChat !== previous.startedChat ||
      next.tab !== previous.tab ||
      next.sessionId !== previous.sessionId ||
      next.worktreeId !== previous.worktreeId
    ) {
      previous = next
    }
    return previous
  }
}

function useAgentMessageSenderChat(
  sender: AgentMessageSender | undefined,
  chatWorktreeId: string | null,
  target?: RuntimeClientTarget,
  dispatchId?: string
): LabelSource {
  // A peer label can name an attached chat and change which host cross-host lookup excludes.
  const party = sender?.bot && !isLocalBotSender(sender) ? undefined : sender?.party
  const { address, orcaSessionId, terminalHandle } = party ?? {}
  const stableTarget = useStableSenderTarget(target)
  const select = useMemo(
    () =>
      labelSourceSelector(
        address !== undefined
          ? {
              address,
              orcaSessionId: orcaSessionId ?? null,
              terminalHandle: terminalHandle ?? null
            }
          : undefined,
        chatWorktreeId,
        stableTarget,
        dispatchId
      ),
    [address, orcaSessionId, terminalHandle, chatWorktreeId, stableTarget, dispatchId]
  )
  return useLeasedSenderSelector(NO_ROWS, select)
}

const subscribeToNothing = (): (() => void) => () => {}
const sameHostBotIndex = createSameHostBotIndexCache<Bot>()

function useSameHostFallbackBot(
  sender: AgentMessageSender | undefined,
  receivingHostId: ReturnType<typeof normalizeExecutionHostId>,
  enabled: boolean
): Bot | null {
  const botsEnabled = useBotsEnabled()
  const active = enabled && botsEnabled && receivingHostId !== null
  const read = useCallback((): Bot | null => {
    if (!active || !receivingHostId) {
      return null
    }
    return resolveSameHostSenderBot(sender, sameHostBotIndex(readHostBots(receivingHostId)))
  }, [active, receivingHostId, sender])
  return useSyncExternalStore(active ? subscribeToBotCatalog : subscribeToNothing, read, read)
}

function useSenderChatBot(chat: LabelSource, sender: AgentMessageSender | undefined): Bot | null {
  const hostId = normalizeExecutionHostId(chat.host)
  return useBotForWorkspace(
    hostId && isLocalBotSender(sender, chat.startedChat) ? chat.worktreeId : null,
    hostId ?? undefined
  )
}

/** The bot whose home the sender's chat is in, or its paired host's bot for cross-machine bot mail; null for any other sender. */
export function useAgentMessageSenderBot(
  sender: AgentMessageSender | undefined,
  chatWorktreeId: string | null,
  target?: RuntimeClientTarget,
  dispatchId?: string
): Bot | null {
  const chat = useAgentMessageSenderChat(sender, chatWorktreeId, target, dispatchId)
  const localBot = useSenderChatBot(chat, sender)
  const receivingHostId = normalizeExecutionHostId(
    chat.host ?? (target ? executionHostIdForStructuredTarget(target) : null)
  )
  const sameHostFallbackBot = useSameHostFallbackBot(
    sender,
    receivingHostId,
    localBot === null && isLocalBotSender(sender) && sender.bot === true
  )
  const needsCrossHost =
    receivingHostId !== null &&
    sender?.bot === true &&
    !sender.teammate &&
    Boolean(sender.botHostId || sender.botId || sender.host)
  const crossHostBot = useCrossHostSenderBot(sender, receivingHostId, needsCrossHost)
  return localBot ?? sameHostFallbackBot ?? crossHostBot
}

/** Live chat names follow the sender's chat on the receiving chat's host; CLI names stay as recorded. */
export function useAgentMessageSenderName(
  sender: AgentMessageSender | undefined,
  chatWorktreeId: string | null,
  target?: RuntimeClientTarget,
  dispatchId?: string
): string | null {
  const t = useTranslate()
  const chat = useAgentMessageSenderChat(sender, chatWorktreeId, target, dispatchId)
  const bot = useSenderChatBot(chat, sender)
  const chatNaming = useStructuredChatNaming(chat.host, chat.sessionId)
  if (!sender) {
    return null
  }
  const systemLabel = systemSenderDisplayLabel(sender.party.address, t)
  if (systemLabel !== null) {
    return systemLabel
  }
  return resolveAgentMessageSenderName({
    localChat: Boolean(chat.sessionId),
    // Keep the sender's saved name when its host's catalog has no matching bot.
    botName:
      agentMessageSavedName(bot ?? undefined) ??
      (sender.bot ? agentMessageSavedName(sender) : null),
    customLabel: chat.tab?.customLabel,
    conversationName: chatNaming.name,
    conversationNameSource: chatNaming.userNamed ? 'user' : undefined,
    snapshotName: sender.name,
    tabLabel: chat.tab?.label,
    address: sender.party.address
  })
}
