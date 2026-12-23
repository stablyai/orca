import { MessageSquarePlus } from 'lucide-react-native'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import { useCallback, useRef, useState } from 'react'
import {
  launchMobileHistoryHandoff,
  type MobileHistoryHandoff
} from '../../../agent-history/mobile-history-session-handoff'
import type { AgentHistoryHandoffLaunchNotice } from '../../../agent-history/use-agent-history-handoff'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useOpenLaunchedAgent } from '../../agent-launch/launched-agent-opener'
import { agentStartedMessage } from '../../agent-launch/mobile-prompted-agent-launch'
import { supportsMobileExistingAgentLaunch } from '../../agent-launch/mobile-existing-agent-launch'
import type { MobileNewTabAgentOption } from '../../agent-launch/mobile-new-tab-agent-options'
import { useMobileSendCompletionGeneration } from '../../use-mobile-send-completion-generation'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileSessionTab } from '../../tabs/mobile-session-tabs'
import type { MobileSessionController } from '../../use-mobile-session-controller'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import { AGENT_SESSION_CONTINUATION_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type {
  AgentSessionContinuationContext,
  AgentSessionHistoryResult
} from '../../../../../src/shared/agent-session/agent-session-wire'
import {
  buildAgentSessionContinuationPrompt,
  type AgentSessionContinuationContextMode
} from '../../../../../src/shared/agent-session/conversation-context/agent-session-continuation'
import { isTuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { buildAgentSessionHandoffContext } from '../../../../../src/shared/native-chat/transcript/agent-session-handoff-context'

type ChatHandoff = {
  title: string
  handoff: MobileHistoryHandoff
  generation: number
  scopeKey: string
  client: RpcClient
}

export function useMobileChatHandoff(scope: MobileSessionController) {
  const t = useMobileTranslation()
  const hostUpdate = useHostUpdateToast().message
  const openLaunchedAgent = useOpenLaunchedAgent()
  const {
    activeSessionTab,
    client,
    connState,
    hostCapabilities,
    hostId,
    nativeChatController,
    isFloatingWorkspaceRoute,
    showNativeChat,
    showToast,
    worktreeId,
    worktreePath
  } = scope
  const { nativeChatAgent, continuationEpoch, nativeChatSession, nativeChatVisualSource } =
    nativeChatController
  const [target, setTarget] = useState<ChatHandoff | null>(null)
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<AgentHistoryHandoffLaunchNotice | null>(null)
  const [mode, setMode] = useState<AgentSessionContinuationContextMode>('focused')
  const inFlight = useRef(false)
  const cancel = useCallback(() => {
    setTarget(null)
    setVisible(false)
    setNotice(null)
  }, [])
  const surfaceKey = JSON.stringify([
    hostId,
    worktreeId,
    activeSessionTab?.id,
    showNativeChat,
    continuationEpoch
  ])
  const generation = useMobileSendCompletionGeneration({ onBlur: cancel, surfaceKey })
  const launchClient = nativeChatVisualSource?.client ?? client
  const current =
    target?.scopeKey === surfaceKey &&
    target.client === launchClient &&
    target.generation === generation()
      ? target
      : null
  const reportNoContext = () =>
    showToast(
      t(
        'agentHistory.handoff.noContext',
        'No session context is available to continue in a new session.'
      ),
      4000
    )

  const canHandOffTab = (tab: MobileSessionTab) =>
    !isFloatingWorkspaceRoute &&
    ((tab.type === 'agent-session' && isTuiAgent(tab.agent)) ||
      (showNativeChat && tab.id === activeSessionTab?.id && isTuiAgent(nativeChatAgent)))

  async function open(tab = activeSessionTab) {
    const isOpenChat = showNativeChat && tab?.id === activeSessionTab?.id
    const agent = tab?.type === 'agent-session' ? tab.agent : nativeChatAgent
    if (
      !tab ||
      !canHandOffTab(tab) ||
      !launchClient ||
      !isTuiAgent(agent) ||
      connState !== 'connected' ||
      inFlight.current
    ) {
      return
    }
    if (!supportsMobileExistingAgentLaunch(hostCapabilities)) {
      showToast(hostUpdate, 4000)
      return
    }

    const started = generation()
    inFlight.current = true
    setBusy(true)
    setNotice(null)
    const title = tab.title
    try {
      const sessionId = tab.type === 'agent-session' ? tab.sessionId : null
      const canReadSavedContext =
        sessionId &&
        hostCapabilities?.includes(AGENT_SESSION_CONTINUATION_CONTEXT_RUNTIME_CAPABILITY)
      const saved = canReadSavedContext
        ? await (async () => {
            const epoch =
              isOpenChat && continuationEpoch
                ? continuationEpoch
                : (
                    await callAgentSession<AgentSessionHistoryResult>(
                      launchClient,
                      'agentSession.history',
                      { sessionId, direction: 'tail', limit: 1 },
                      15_000,
                      { failWhenDisconnected: true }
                    )
                  ).page.epoch
            if (started !== generation()) {
              return null
            }
            return callAgentSession<AgentSessionContinuationContext>(
              launchClient,
              'agentSession.continuationContext',
              { sessionId, workspaceId: worktreeId, expectedCursor: { epoch, sequence: 0 } },
              30_000,
              { failWhenDisconnected: true }
            )
          })().catch(() => null)
        : null
      if (started !== generation()) {
        return
      }
      if (saved?.status === 'superseded') {
        reportNoContext()
        return
      }
      const source = {
        sourceKind: 'chat' as const,
        sourceAgent: agent,
        sourceTitle: title,
        sourceWorkingDirectory: worktreePath,
        capturedText:
          saved?.capturedText ??
          (isOpenChat ? buildAgentSessionHandoffContext(nativeChatSession.messages) : ''),
        transcriptPath: saved?.transcriptPath
      }
      const focused = buildAgentSessionContinuationPrompt(source, 'focused')
      if (!focused) {
        reportNoContext()
        return
      }
      const full = buildAgentSessionContinuationPrompt(source, 'full')
      setMode('focused')
      setTarget({
        title,
        generation: started,
        scopeKey: surfaceKey,
        client: launchClient,
        handoff: { worktreeId, cwd: null, prompts: { focused, ...(full ? { full } : {}) } }
      })
      setVisible(true)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function pick(option: MobileNewTabAgentOption) {
    if (
      !current ||
      current.generation !== generation() ||
      connState !== 'connected' ||
      inFlight.current
    ) {
      return
    }
    setTarget(null)
    inFlight.current = true
    setBusy(true)
    try {
      const result = await launchMobileHistoryHandoff({
        client: current.client,
        hostCapabilities,
        handoff: current.handoff,
        mode,
        option
      })
      if (current.generation !== generation()) {
        return
      }
      switch (result.kind) {
        case 'sent':
          if (result.warning) {
            setNotice({ opens: result.opens, warning: result.warning })
          } else if (!openLaunchedAgent(result.opens)) {
            showToast(agentStartedMessage(null), 4000)
          }
          break
        case 'prompt-not-sent':
          setNotice({ opens: result.opens, prompt: result.prompt })
          break
        case 'host-update':
          showToast(hostUpdate, 4000)
          break
        case 'not-started':
        case 'unconfirmed':
          showToast(result.message, 4000)
          break
      }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function actionsForTab(tab: MobileSessionTab, disabled: boolean): ActionSheetAction[] {
    if (!canHandOffTab(tab)) {
      return []
    }
    return [
      {
        id: 'handoffChat',
        label: t('agentHistory.handoff.title', 'Hand off to agent'),
        icon: MessageSquarePlus,
        disabled: disabled || busy,
        closeBeforePress: true,
        onPress: () => void open(tab)
      }
    ]
  }

  return {
    actionsForTab,
    notice,
    dismissNotice: () => setNotice(null),
    drawer: current
      ? {
          visible,
          client: launchClient,
          connState,
          hostId,
          hostCapabilities,
          worktreeId,
          sessionTitle: current.title,
          contextMode: current.handoff.prompts.full ? mode : null,
          onContextModeChange: setMode,
          onClose: () => setVisible(false),
          onClosed: () => setTarget(null),
          onPick: (option: MobileNewTabAgentOption) => void pick(option)
        }
      : null
  }
}
