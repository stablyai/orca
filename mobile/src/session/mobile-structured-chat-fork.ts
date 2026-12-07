import { translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import { AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY } from '../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import type {
  StructuredAgentSessionCreateParams,
  StructuredAgentSessionForkSource
} from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  createMobileStructuredAgentSession,
  forkMobileStructuredAgentSession
} from './native-chat/agent-session/mobile-structured-agent-session-launch'
import { launchAgentInExistingWorkspace } from './agent-launch/mobile-existing-agent-launch'
import { readAgentLaunchSupport } from './agent-launch/agent-launch-request'
import { reserveMobileAgentLaunch } from './agent-launch/mobile-agent-launch-reservation'
import {
  queueMobileCreatedSessionDraft,
  seedMobileCreatedChatMessageDraft,
  type MobileCreatedSessionMessageDraft
} from './native-chat/composer/drafts/mobile-created-chat-draft'
import {
  launchedSelection,
  withLaunchReply,
  withoutUnansweredLaunch
} from './tabs/pending-session-selection'
import { releaseTerminalCreateLock } from '../terminal/session/creation/terminal-create-lock'
import type { MobileSessionAttachmentsModel } from '../files/attachments/use-mobile-session-attachments'
import type { MobileSessionTerminalCreateOptions } from '../terminal/session/creation/mobile-session-terminal-create-request'

type ForkScope = Pick<
  MobileSessionAttachmentsModel,
  | 'hostId'
  | 'client'
  | 'worktreeId'
  | 'creatingTerminalRef'
  | 'setCreating'
  | 'pendingSelectionRef'
  | 'fetchSessionTabs'
  | 'showToast'
  | 'hostCapabilities'
  | 'sessionTabsRef'
  | 'activeSessionTabId'
> & {
  handleCreateTerminal?: (
    agent?: TuiAgent,
    options?: MobileSessionTerminalCreateOptions,
    nativeChatDefault?: boolean
  ) => Promise<unknown>
}

function attachCreatedSessionDraft(
  scope: Pick<ForkScope, 'hostId' | 'worktreeId' | 'sessionTabsRef'>,
  sessionId: string,
  draft: MobileCreatedSessionMessageDraft | undefined,
  knownTabId?: string
): void {
  if (!draft) {
    return
  }
  const tabId =
    knownTabId ??
    scope.sessionTabsRef.current.find(
      (tab) => tab.type === 'agent-session' && tab.sessionId === sessionId
    )?.id
  if (tabId) {
    seedMobileCreatedChatMessageDraft(scope.hostId, scope.worktreeId, tabId, draft)
  } else {
    queueMobileCreatedSessionDraft(scope.hostId, scope.worktreeId, sessionId, draft)
  }
}

function activePlacementTabId(
  scope: Pick<ForkScope, 'hostCapabilities' | 'sessionTabsRef' | 'activeSessionTabId'>
): string | undefined {
  if (!scope.hostCapabilities?.includes(AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY)) {
    return undefined
  }
  const tab = scope.sessionTabsRef.current.find((c) => c.id === scope.activeSessionTabId)
  return tab ? (tab.type === 'terminal' ? tab.parentTabId : tab.id) : undefined
}

/** Right after the source chat's tab, read before anything awaits so a later tab switch can't move it.
 *  The host finds the tab's group; a missing anchor falls back to its usual place. */
export function mobileChatForkTabPlacement(
  scope: Pick<ForkScope, 'hostCapabilities' | 'sessionTabsRef'>,
  sourceSessionId: string
): StructuredAgentSessionCreateParams['tabPlacement'] {
  if (!scope.hostCapabilities?.includes(AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY)) {
    return undefined
  }
  const source = scope.sessionTabsRef.current.find(
    (tab) => tab.type === 'agent-session' && tab.sessionId === sourceSessionId
  )
  return source ? { afterTabId: source.id } : undefined
}

/** Creates the fork through the phone's ordinary chat create and selects it; the source is untouched.
 *  Resolves once the outcome is known, so the caller's action stays disabled until then. */
export async function forkMobileStructuredChat(
  scope: ForkScope,
  agent: TuiAgent,
  forkFrom: StructuredAgentSessionForkSource,
  draft?: MobileCreatedSessionMessageDraft
): Promise<void> {
  const agentName = TUI_AGENT_DISPLAY_NAMES[agent]
  const report = (message: string): void => {
    triggerError()
    scope.showToast(message, 3000)
  }
  const { client } = scope
  const tabPlacement = mobileChatForkTabPlacement(scope, forkFrom.sessionId)
  if (!client || scope.creatingTerminalRef.current) {
    report(mobileChatForkCopy.busy(agentName))
    return
  }
  const lock = `mobile-fork:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  scope.creatingTerminalRef.current = lock
  scope.setCreating(true)
  // Arm before requesting so later user tab picks supersede the fork.
  scope.pendingSelectionRef.current = launchedSelection(lock, {}, null)
  try {
    const result = await forkMobileStructuredAgentSession(
      client,
      scope.worktreeId,
      agent,
      forkFrom,
      tabPlacement
    )
    if (result.kind === 'created') {
      attachCreatedSessionDraft(scope, result.sessionId, draft)
      scope.pendingSelectionRef.current = withLaunchReply(scope.pendingSelectionRef.current, lock, {
        sessionId: result.sessionId
      })
      void scope.fetchSessionTabs()
    } else if (result.kind === 'unknown') {
      report(mobileChatForkCopy.unconfirmed(agentName))
    } else {
      report(mobileChatForkCopy.failed(agentName, result.message))
    }
  } catch {
    report(mobileChatForkCopy.unconfirmed(agentName))
  } finally {
    scope.pendingSelectionRef.current = withoutUnansweredLaunch(
      scope.pendingSelectionRef.current,
      lock
    )
    releaseTerminalCreateLock(scope, lock)
  }
}

/** Opens a fresh chat of the same agent in this workspace with the message prefilled in its composer. */
export async function startMobileChatWithMessage(
  scope: ForkScope,
  agent: TuiAgent,
  draft: MobileCreatedSessionMessageDraft,
  fallbackText: string
): Promise<void> {
  const agentName = TUI_AGENT_DISPLAY_NAMES[agent]
  const report = (message: string) => {
    triggerError()
    scope.showToast(message, 3000)
  }
  const { client } = scope
  if (!client || scope.creatingTerminalRef.current) {
    report(mobileChatForkCopy.busy(agentName))
    return
  }
  const lock = `mobile-fork-fresh:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const reservation = reserveMobileAgentLaunch(agent, scope.hostCapabilities, randomV4Uuid)
  const afterTabId = activePlacementTabId(scope)
  const launchSupport = readAgentLaunchSupport(scope.hostCapabilities)
  const hasImageBlocks = draft.blocks.some((block) => block.type === 'image-ref')
  scope.creatingTerminalRef.current = lock
  scope.setCreating(true)
  scope.pendingSelectionRef.current = launchedSelection(lock, reservation, null)
  let fallbackToTerminal = false
  try {
    const launched = await launchAgentInExistingWorkspace({
      client,
      hostCapabilities: scope.hostCapabilities,
      worktreeId: scope.worktreeId,
      agent,
      surface: 'chat',
      nativeChatDefault: true,
      reservation,
      ...(afterTabId ? { placement: { afterTabId } } : {}),
      ...(launchSupport &&
      launchSupport.supportsDraftPrompt &&
      !hasImageBlocks &&
      fallbackText.trim()
        ? { prompt: { text: fallbackText, delivery: 'draft' as const } }
        : {})
    })
    if (launched.kind === 'launched') {
      const { outcome } = launched.result
      if (outcome.kind === 'structured') {
        attachCreatedSessionDraft(scope, outcome.sessionId, draft, outcome.tabId)
      }
      scope.pendingSelectionRef.current = withLaunchReply(
        scope.pendingSelectionRef.current,
        lock,
        outcome.kind === 'structured'
          ? { sessionId: outcome.sessionId }
          : { handle: outcome.handle }
      )
      void scope.fetchSessionTabs()
    } else if (launched.kind === 'failed' || launched.kind === 'unknown') {
      report(launched.message)
    } else if (launched.kind === 'unsupported') {
      const created = await createMobileStructuredAgentSession(client, scope.worktreeId, agent)
      if (created.kind === 'created') {
        attachCreatedSessionDraft(scope, created.sessionId, draft)
        scope.pendingSelectionRef.current = withLaunchReply(
          scope.pendingSelectionRef.current,
          lock,
          {
            sessionId: created.sessionId
          }
        )
        void scope.fetchSessionTabs()
      } else if (created.kind === 'unsupported') {
        fallbackToTerminal = true
      } else {
        report(created.message)
      }
    }
  } catch {
    report(mobileChatForkCopy.unconfirmed(agentName))
  } finally {
    scope.pendingSelectionRef.current = withoutUnansweredLaunch(
      scope.pendingSelectionRef.current,
      lock
    )
    releaseTerminalCreateLock(scope, lock)
  }
  if (fallbackToTerminal && scope.handleCreateTerminal) {
    await scope.handleCreateTerminal(
      agent,
      fallbackText.trim() ? { initialPrompt: fallbackText, enter: false } : undefined
    )
  }
}

const mobileChatForkCopy = {
  busy: (agent: string) =>
    translate(
      'chat.fork.busy',
      'Another chat or terminal is opening. Wait, then fork the {{agent}} chat again.',
      { agent }
    ),
  unconfirmed: (agent: string) =>
    translate(
      'chat.fork.unconfirmed',
      "{{agent}} couldn't confirm the fork. It may have opened anyway; check Session History before forking again.",
      { agent }
    ),
  failed: (agent: string, detail: string) =>
    translate('chat.fork.failed', "{{agent}} couldn't fork this chat. {{detail}}", {
      agent,
      detail
    })
}
