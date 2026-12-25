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
import {
  agentLaunchUnconfirmedMessage,
  launchAgentInExistingWorkspace
} from './agent-launch/mobile-existing-agent-launch'
import { readAgentLaunchSupport } from './agent-launch/agent-launch-request'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'
import { reserveMobileAgentLaunch } from './agent-launch/mobile-agent-launch-reservation'
import {
  attachMobileCreatedChatDraft,
  mobileCreatedChatDraftBlockedMessage,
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

export type MobileStructuredChatForkScope = Pick<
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
    options?: MobileSessionTerminalCreateOptions
  ) => Promise<unknown>
}

type PreparedDraft = { draft: MobileCreatedSessionMessageDraft; fallbackText: string }

function reportLaunchError(
  scope: Pick<MobileStructuredChatForkScope, 'showToast'>,
  message: string
): void {
  triggerError()
  scope.showToast(message, 3000)
}

function finishLaunchedSurface(
  scope: MobileStructuredChatForkScope,
  lock: string,
  target: { sessionId: string } | { handle: string },
  draft: MobileCreatedSessionMessageDraft | null,
  uncopyableImages = draft?.uncopyableImages
): void {
  let blocked = false
  if (draft) {
    const isSession = 'sessionId' in target
    const tabId = scope.sessionTabsRef.current.find((t) =>
      isSession
        ? t.type === 'agent-session' && t.sessionId === target.sessionId
        : t.type === 'terminal' && t.terminal === target.handle
    )?.id
    const targetId = isSession ? target.sessionId : `terminal:${target.handle}`
    blocked =
      attachMobileCreatedChatDraft(scope.hostId, scope.worktreeId, tabId, targetId, draft) ===
      'blocked'
  }
  const toast = blocked
    ? mobileCreatedChatDraftBlockedMessage()
    : uncopyableImages
      ? translate('chat.newChat.imagesNotCopied', "Some images couldn't be copied to the new chat.")
      : null
  if (toast) {
    scope.showToast(toast, 3500)
  }
  scope.pendingSelectionRef.current = withLaunchReply(
    scope.pendingSelectionRef.current,
    lock,
    target
  )
  void scope.fetchSessionTabs()
}

/** Right after the source chat's tab, read before anything awaits so a later tab switch can't move it.
 *  The host finds the tab's group; a missing anchor falls back to its usual place. */
export function mobileChatForkTabPlacement(
  scope: Pick<MobileStructuredChatForkScope, 'hostCapabilities' | 'sessionTabsRef'>,
  sourceSessionId: string
): StructuredAgentSessionCreateParams['tabPlacement'] {
  if (!scope.hostCapabilities?.includes(AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY)) {
    return undefined
  }
  // A terminal chat's recap fork anchors on its terminal tab, as a chat's on its own.
  const source = scope.sessionTabsRef.current.find(
    (tab) => resolveMobileNativeChatSessionId(tab) === sourceSessionId
  )
  return source ? { afterTabId: source.id } : undefined
}

/** Creates the fork through the phone's ordinary chat create and selects it; the source is untouched.
 *  Resolves once the outcome is known, so the caller's action stays disabled until then. */
export async function forkMobileStructuredChat(
  scope: MobileStructuredChatForkScope,
  agent: TuiAgent,
  forkFrom: StructuredAgentSessionForkSource,
  /** Another agent's fork: a fresh chat whose first message recaps this one. */
  recap?: string
): Promise<void> {
  const agentName = TUI_AGENT_DISPLAY_NAMES[agent]
  const { client } = scope
  const tabPlacement = mobileChatForkTabPlacement(scope, forkFrom.sessionId)
  if (!client || scope.creatingTerminalRef.current) {
    reportLaunchError(scope, mobileChatForkCopy.busy(agentName))
    return
  }
  const lock = `mobile-fork:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  scope.creatingTerminalRef.current = lock
  scope.setCreating(true)
  // Arm before requesting so later user tab picks supersede the fork.
  scope.pendingSelectionRef.current = launchedSelection(lock, {}, null)
  try {
    const result = recap
      ? await createMobileStructuredAgentSession(
          client,
          scope.worktreeId,
          agent,
          undefined,
          tabPlacement,
          recap
        )
      : await forkMobileStructuredAgentSession(
          client,
          scope.worktreeId,
          agent,
          forkFrom,
          tabPlacement
        )
    if (result.kind === 'created') {
      scope.pendingSelectionRef.current = withLaunchReply(scope.pendingSelectionRef.current, lock, {
        sessionId: result.sessionId
      })
      void scope.fetchSessionTabs()
    } else if (result.kind === 'unknown') {
      reportLaunchError(scope, mobileChatForkCopy.unconfirmed(agentName))
    } else {
      const detail = result.kind === 'failed' ? result.message : mobileChatForkCopy.unsupported()
      reportLaunchError(scope, mobileChatForkCopy.failed(agentName, detail))
    }
  } catch {
    reportLaunchError(scope, mobileChatForkCopy.unconfirmed(agentName))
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
  scope: MobileStructuredChatForkScope,
  agent: TuiAgent,
  prepareDraft: () => Promise<PreparedDraft | null>,
  onResolvedCopyText?: (text: string) => void
): Promise<void> {
  const agentName = TUI_AGENT_DISPLAY_NAMES[agent]
  const { client, hostCapabilities, worktreeId } = scope
  if (!client || scope.creatingTerminalRef.current) {
    return reportLaunchError(scope, mobileNewChatCopy.busy(agentName))
  }
  const lock = `mobile-new-chat:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const reservation = reserveMobileAgentLaunch(agent, hostCapabilities, randomV4Uuid)
  const activeTab = hostCapabilities?.includes(AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY)
    ? scope.sessionTabsRef.current.find((c) => c.id === scope.activeSessionTabId)
    : undefined
  const afterTabId = activeTab?.type === 'terminal' ? activeTab.parentTabId : activeTab?.id
  const launchSupport = readAgentLaunchSupport(hostCapabilities)
  scope.creatingTerminalRef.current = lock
  scope.setCreating(true)
  scope.pendingSelectionRef.current = launchedSelection(lock, reservation, null)
  let terminalFallback: { text: string; hasAnyImages: boolean } | null = null
  try {
    const prepared = await prepareDraft()
    if (!prepared) {
      return
    }
    const { draft, fallbackText } = prepared
    if (fallbackText) {
      onResolvedCopyText?.(fallbackText)
    }
    const hasAnyImages = draft.blocks.some((b) => b.type === 'image-ref')
    const sendDraftPrompt =
      Boolean(launchSupport && launchSupport.supportsDraftPrompt && fallbackText.trim()) &&
      !draft.blocks.some((b) => b.type === 'image-ref' && Boolean(b.path))
    const launched = await launchAgentInExistingWorkspace({
      client,
      hostCapabilities,
      worktreeId,
      agent,
      surface: 'chat',
      nativeChatDefault: true,
      reservation,
      ...(afterTabId ? { placement: { afterTabId } } : {}),
      ...(sendDraftPrompt ? { prompt: { text: fallbackText, delivery: 'draft' as const } } : {})
    })
    if (launched.kind === 'launched') {
      const { outcome } = launched.result
      finishLaunchedSurface(
        scope,
        lock,
        outcome.kind === 'structured'
          ? { sessionId: outcome.sessionId }
          : { handle: outcome.handle },
        outcome.kind === 'terminal' && sendDraftPrompt ? null : draft,
        draft.uncopyableImages
      )
    } else if (launched.kind === 'failed' || launched.kind === 'unknown') {
      reportLaunchError(scope, launched.message)
    } else if (launched.kind === 'unsupported') {
      const created = await createMobileStructuredAgentSession(client, worktreeId, agent)
      if (created.kind === 'created') {
        finishLaunchedSurface(scope, lock, { sessionId: created.sessionId }, draft)
      } else if (created.kind === 'unsupported') {
        terminalFallback = { text: fallbackText, hasAnyImages }
      } else {
        reportLaunchError(scope, created.message)
      }
    }
  } catch {
    reportLaunchError(scope, agentLaunchUnconfirmedMessage())
  } finally {
    scope.pendingSelectionRef.current = withoutUnansweredLaunch(
      scope.pendingSelectionRef.current,
      lock
    )
    releaseTerminalCreateLock(scope, lock)
  }
  if (terminalFallback && scope.handleCreateTerminal) {
    const noImages = translate(
      'chat.newChat.terminalImagesNotCopied',
      "Images couldn't be copied to the terminal."
    )
    const { text, hasAnyImages } = terminalFallback
    if (hasAnyImages && !text.trim()) {
      return reportLaunchError(scope, noImages)
    }
    await scope.handleCreateTerminal(
      agent,
      text.trim()
        ? {
            initialPrompt: text,
            enter: false,
            successToast: hasAnyImages
              ? noImages
              : translate('chat.newChat.draftAdded', 'Message added to the new chat.')
          }
        : undefined
    )
  }
}

const mobileNewChatCopy = {
  busy: (agent: string) =>
    translate(
      'chat.newChat.busy',
      'Another chat or terminal is opening. Wait, then try starting the {{agent}} chat again.',
      { agent }
    )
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
    }),
  unsupported: () =>
    translate(
      'chat.fork.unsupported',
      'This host runs an older Orca. Update Orca on the host, then try again.'
    )
}
