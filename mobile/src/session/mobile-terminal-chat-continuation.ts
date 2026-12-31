import type { MobileSessionGroups } from './mobile-session-groups'
import { translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import { hasUnsettledOrchestrationDispatch } from '../../../src/shared/agent-status/contracts/agent-status-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { CLI_CONVERSATION_ADOPTING_AGENTS } from '../../../src/shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { cliChatResumeCloseFromProbe } from '../../../src/shared/agent-session/view/cli-chat-resume-close-verdict'
import { probePtyRunningWorkWithInspection } from '../../../src/shared/terminal/pty/lifecycle/pty-running-work-probe'
import type { TerminalProcessInspection } from '../../../src/shared/terminal/pty/lifecycle/terminal-process-inspection'
import { STRUCTURED_AGENT_SESSION_CLI_SOURCE_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type { AgentSessionRefusalReference } from '../../../src/shared/agent-session/failures/agent-session-wire-refusals'
import {
  readyTerminalForChat,
  TERMINAL_MOVE_READ_ROWS,
  type TerminalChatMove
} from '../../../src/shared/agent-session/view/terminal-chat-move'
import { nativeChatTerminalWrite } from '../terminal/session/mobile-session-terminal-operations'
import {
  holdTerminalWords,
  type HeldTerminalWords
} from './native-chat/composer/drafts/mobile-unsent-terminal-words'
import {
  readMobileTerminalDraft,
  shownTerminalLine
} from './native-chat/composer/delivery/mobile-native-chat-send'
import { getMobileSessionTabTitle } from './tabs/mobile-terminal-tab-agent'
import { askMobileTerminalStop } from './native-chat/history/MobileTerminalLossConfirm'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import { mobileAgentSessionRefusalText } from './native-chat/agent-session/mobile-agent-session-refusal-text'
import {
  preflightMobileStructuredAgentResume,
  resumeMobileStructuredAgentSession
} from './native-chat/agent-session/mobile-structured-agent-session-launch'
import type { MobileTerminalChatContinuation } from './native-chat/history/mobile-terminal-chat-continuation-actions'
import {
  terminalExitWait,
  terminalProcessInspect
} from '../terminal/host-operations/mobile-terminal-operations'
import {
  launchedSelection,
  withLaunchReply,
  withoutUnansweredLaunch
} from './tabs/pending-session-selection'
import { releaseTerminalCreateLock } from '../terminal/session/creation/terminal-create-lock'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

export type MobileTerminalChatContinuationScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'tabState'
  | 'creation'
  | 'selection'
  | 'feedback'
  | 'tabReconciliation'
  | 'closeActions'
>

const PROBE_TIMEOUT_MS = 5_000
// The host's create judges writers again, so a slow exit only costs a refusal the user can retry.
const EXIT_WAIT_MS = 10_000
// Long enough for a dropped link to come back.
const LOST_CLOSE_CHECKS = 5
const LOST_CLOSE_CHECK_MS = 2_000

/** The phone's "Resume in new chat" on a terminal: the same keep/close rule and host checks as the
 *  desktop's, then one chat create that takes the conversation over. Resolves once settled. */
export async function continueMobileTerminalInChat(
  scope: MobileTerminalChatContinuationScope,
  source: MobileTerminalChatContinuation,
  /** The computer's shared update line, so a refusal only an update fixes names it. */
  hostUpdate?: string
): Promise<void> {
  const agentName = TUI_AGENT_DISPLAY_NAMES[source.agent]
  const report = (message: string): void => {
    triggerError()
    scope.feedback.showToast(message, 4000)
  }
  const { client } = scope.connection
  if (!client || scope.creation.creatingTerminalRef.current) {
    report(copy.busy())
    return
  }
  const lock = `mobile-continue:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  scope.creation.creatingTerminalRef.current = lock
  scope.creation.setCreating(true)
  // Armed before anything awaits, so a tab the user picks meanwhile supersedes the chat.
  scope.selection.pendingSelectionRef.current = launchedSelection(lock, {}, null)
  /** Null when nobody can say. */
  let closed: boolean | null = false
  let kept: HeldTerminalWords | undefined
  let fresh = false
  try {
    const { probe, close } = await probeTerminalClose(client, source)
    if (close === null) {
      report(copy.uncheckable())
      return
    }
    if (close === 'ask') {
      report(copy.otherJob(probe?.foregroundProcess ?? agentName))
      return
    }
    const closes = close === 'close'
    const agent = await admittedChatAgent(client, scope.route.worktreeId, source, closes, report)
    if (!agent) {
      return
    }
    if (closes) {
      const { hostId, worktreeId } = scope.route
      kept = holdTerminalWords(hostId, worktreeId, source.tab.id, source.providerSessionId)
      const ready = await readyTerminalForChat(terminalChatMove(client, scope, source, kept.keep))
      if (ready.kind !== 'ready') {
        if (ready.kind === 'unsaved') {
          report(copy.failed(copy.tryAgain(), false))
        } else if (ready.kind === 'unknown') {
          report(copy.uncheckable())
        }
        return
      }
      // The preflight took a round trip, so the pane may now run something else, or its agent
      // another conversation; only this conversation's agent is the user's to stop.
      const recheck = await probeTerminalClose(client, source)
      const holds = await ready.holds()
      const live = liveTerminalTab(scope, source)
      if (
        recheck.close !== 'close' ||
        !holds ||
        !ready.mayClose() ||
        live?.terminal !== source.terminal ||
        hasUnsettledOrchestrationDispatch(live.agentStatus?.orchestration)
      ) {
        report(copy.terminalChanged())
        return
      }
      closed = await closeSettledTerminal(client, scope, source, ready.typed)
      if (!closed) {
        if (closed === null) {
          report(copy.unconfirmed())
        }
        return
      }
    }
    const useCliSource =
      !closes &&
      scope.connection.hostCapabilities?.includes(
        STRUCTURED_AGENT_SESSION_CLI_SOURCE_RUNTIME_CAPABILITY
      )
    const tabPlacement =
      source.tab.parentTabId &&
      scope.connection.hostCapabilities?.includes(
        AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY
      )
        ? { afterTabId: source.tab.parentTabId }
        : undefined
    let result = await resumeMobileStructuredAgentSession(
      client,
      scope.route.worktreeId,
      agent,
      {
        providerSessionId: source.providerSessionId,
        ...(useCliSource
          ? { cliSource: { workspaceId: scope.route.worktreeId, paneKey: source.paneKey } }
          : {})
      },
      tabPlacement
    )
    // A conversation the terminal never saved has nothing to take over; as on desktop, the chat
    // starts fresh rather than leaving the user with neither.
    if (
      closed &&
      result.kind === 'failed' &&
      result.refusal?.code === 'agent_session_identity_required' &&
      result.refusal.details?.reason === 'transcriptNotFound'
    ) {
      fresh = true
      result = await resumeMobileStructuredAgentSession(
        client,
        scope.route.worktreeId,
        agent,
        undefined,
        tabPlacement
      )
    }
    if (result.kind === 'created') {
      kept?.leave(result.sessionId)
      kept = undefined
      scope.selection.pendingSelectionRef.current = withLaunchReply(
        scope.selection.pendingSelectionRef.current,
        lock,
        { sessionId: result.sessionId }
      )
      void scope.tabReconciliation.fetchSessionTabs()
    } else if (result.kind === 'unknown') {
      report(copy.unconfirmed())
    } else {
      // Agent History holds the conversation only when the terminal had saved one.
      report(
        copy.failed(
          refusalWords(result.refusal, result.message || undefined, hostUpdate),
          closed === true && !fresh
        )
      )
    }
  } catch {
    report(closed ? copy.unconfirmed() : copy.failed(copy.tryAgain(), false))
  } finally {
    if (kept) {
      await settleHeldWords(kept, closed, client, source)
    }
    scope.selection.pendingSelectionRef.current = withoutUnansweredLaunch(
      scope.selection.pendingSelectionRef.current,
      lock
    )
    releaseTerminalCreateLock(scope.creation, lock)
  }
}

/** Unlike desktop, the phone has no running-process prompt to fall back on, so it acts only on
 *  the host's proof of what the pane runs: an unanswered check (slow link), or work running
 *  under no name, closes nothing. */
async function probeTerminalClose(client: RpcClient, source: MobileTerminalChatContinuation) {
  const inspect = async (terminal: string): Promise<TerminalProcessInspection> => {
    const reply = await terminalProcessInspect.request(
      client,
      { terminal, scanChildProcesses: true },
      { timeoutMs: PROBE_TIMEOUT_MS }
    )
    const inspection = terminalProcessInspect.interpret(reply)
    if (!inspection) {
      throw new Error('inspection unavailable')
    }
    return inspection
  }
  const [probe] = await probePtyRunningWorkWithInspection(
    [source.terminal],
    { timeoutMs: PROBE_TIMEOUT_MS },
    inspect
  )
  return !probe ||
    probe.verdict === 'unverifiable' ||
    (probe.verdict === 'live' && !probe.foregroundProcess)
    ? { probe, close: null }
    : { probe, close: cliChatResumeCloseFromProbe(probe, source.agent) }
}

/** Closes the terminal and waits for its agent to exit; null when nobody can say whether it went. */
async function closeSettledTerminal(
  client: RpcClient,
  scope: MobileTerminalChatContinuationScope,
  source: MobileTerminalChatContinuation,
  /** The host refuses the close once anyone typed more than this. */
  expectedTyped: number
): Promise<boolean | null> {
  // Asked before the close so the host is already watching when the pane goes.
  const exited = terminalExitWait
    .request(
      client,
      { terminal: source.terminal, for: 'exit', timeoutMs: EXIT_WAIT_MS },
      { timeoutMs: EXIT_WAIT_MS + 2_000 }
    )
    .catch(() => undefined)
  const reply = await scope.closeActions.handleCloseSessionTab(source.tab, [source.tab.id], {
    expectedTerminal: source.terminal,
    expectedTyped
  })
  const closed = reply ?? ((await isTabGone(scope, source)) || null)
  if (closed) {
    await exited
  }
  return closed
}

async function settleHeldWords(
  kept: HeldTerminalWords,
  closed: boolean | null,
  client: RpcClient,
  source: MobileTerminalChatContinuation
): Promise<void> {
  if (closed) {
    kept.leave()
  } else if (closed === null) {
    kept.wait()
  } else {
    kept.stay(shownTerminalLine(await readTerminal(client, source)))
  }
}

/** Whether the host's tabs say the terminal went, after a close whose reply was lost. */
async function isTabGone(
  scope: MobileTerminalChatContinuationScope,
  source: MobileTerminalChatContinuation
): Promise<boolean> {
  for (let attempt = 0; attempt < LOST_CLOSE_CHECKS; attempt += 1) {
    await scope.tabReconciliation.fetchSessionTabs()
    if (!liveTerminalTab(scope, source)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, LOST_CLOSE_CHECK_MS))
  }
  return false
}

const readTerminal = (client: RpcClient, { terminal }: MobileTerminalChatContinuation) =>
  readMobileTerminalDraft(client, terminal, PROBE_TIMEOUT_MS, TERMINAL_MOVE_READ_ROWS)

function terminalChatMove(
  client: RpcClient,
  scope: MobileTerminalChatContinuationScope,
  source: MobileTerminalChatContinuation,
  keep: HeldTerminalWords['keep']
): TerminalChatMove {
  const { terminal, agent, providerSessionId: conversationId } = source
  return {
    agent,
    conversationId,
    read: () => readTerminal(client, source),
    status: () => liveTerminalTab(scope, source)?.agentStatus,
    press: (text) => nativeChatTerminalWrite.request(client, { terminal, text }),
    ask: (stake) => {
      const title = getMobileSessionTabTitle(source.tab, translate, agent)
      return askMobileTerminalStop({ title: title || TUI_AGENT_DISPLAY_NAMES[agent], ...stake })
    },
    keep,
    isCancelled: () => scope.connection.client !== client
  }
}

function liveTerminalTab(
  { tabState }: MobileTerminalChatContinuationScope,
  source: MobileTerminalChatContinuation
) {
  const tab = tabState.sessionTabsRef.current.find(({ id }) => id === source.tab.id)
  return tab?.type === 'terminal' ? tab : undefined
}

/** The first chat agent the host admits for this conversation, asked before the terminal closes;
 *  null once a refusal has been said. */
async function admittedChatAgent(
  client: RpcClient,
  worktreeId: string,
  source: MobileTerminalChatContinuation,
  closes: boolean,
  report: (message: string) => void
): Promise<TuiAgent | null> {
  for (const agent of CLI_CONVERSATION_ADOPTING_AGENTS[source.agent]) {
    const refusal = await preflightMobileStructuredAgentResume(client, worktreeId, agent, {
      providerSessionId: source.providerSessionId,
      // Only the pane this closes: another split running the conversation must still refuse.
      ...(closes ? { closingPaneKeys: [source.paneKey] } : {})
    })
    if (!refusal) {
      return agent
    }
    // A refusal about this conversation (another writer, another folder) holds for every agent;
    // one about this agent leaves the next to try.
    if (refusal.refusal && refusal.refusal.code !== 'structured_agent_session_unsupported') {
      report(copy.failed(refusalWords(refusal.refusal), false))
      return null
    }
    // No answer at all (a dropped link) says nothing about the agent.
    if (!refusal.refusal && !refusal.reason) {
      report(copy.failed(copy.tryAgain(), false))
      return null
    }
  }
  report(copy.unavailable(TUI_AGENT_DISPLAY_NAMES[source.agent]))
  return null
}

function refusalWords(
  refusal: AgentSessionRefusalReference | undefined,
  fallback = copy.tryAgain(),
  hostUpdate?: string
): string {
  if (
    refusal?.code === 'agent_session_operation_invalid' &&
    refusal.details?.reason === 'workerTaskOpen'
  ) {
    return copy.workerTaskOpen()
  }
  return refusal ? mobileAgentSessionRefusalText(refusal, translate, hostUpdate) : fallback
}

const copy = {
  busy: () =>
    translate(
      'session.terminalChatContinuation.busy',
      'Another chat or terminal is opening. Wait, then try again.'
    ),
  otherJob: (process: string) =>
    translate(
      'session.terminalChatContinuation.otherJob',
      '{{process}} is running in this terminal. Quit it, then continue in chat.',
      { process }
    ),
  unavailable: (agent: string) =>
    translate(
      'session.terminalChatContinuation.unavailable',
      "{{agent}} chats aren't available on this computer.",
      { agent }
    ),
  uncheckable: () =>
    translate(
      'session.terminalChatContinuation.uncheckable',
      "Orca couldn't check what's running in this terminal. Try again."
    ),
  terminalChanged: () =>
    translate(
      'session.terminalChatContinuation.terminalChanged',
      'This terminal changed while Orca checked it. Try again.'
    ),
  tryAgain: () => translate('session.terminalChatContinuation.tryAgain', 'Try again.'),
  failed: (detail: string, terminalClosed: boolean) =>
    terminalClosed
      ? translate(
          'session.terminalChatContinuation.failedAfterClose',
          "Couldn't continue in chat. {{detail}} The conversation is in Agent History.",
          { detail }
        )
      : translate(
          'session.terminalChatContinuation.failed',
          "Couldn't continue in chat. {{detail}}",
          {
            detail
          }
        ),
  unconfirmed: () =>
    translate(
      'session.terminalChatContinuation.unconfirmed',
      "Orca couldn't confirm the chat opened. Check your tabs before trying again."
    ),
  workerTaskOpen: () =>
    translate(
      'session.terminalChatContinuation.workerTaskOpen',
      'This terminal still has an open worker task. Try again after that task ends.'
    )
}
