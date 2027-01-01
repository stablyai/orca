// Pre-bind keys would prefix the launch command; draft until agent readiness and discard if the user starts driving the live screen.

import { useAppStore } from '@/store/index'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveDraftPasteReadyTimeoutMs } from '#shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import { waitForAgentDraftInputReady } from '@/lib/agent-session/messaging/paste/agent-draft-readiness'
import { sendAgentDraftPasteContentNow } from '@/lib/agent-session/messaging/paste/agent-draft-paste-content'
import { runTerminalPtyInputTransaction } from '@/lib/terminal/input/terminal-pty-input-transaction'
import { createPasteReadinessTimeoutNotice } from '@/lib/agent-session/launch/prompt/launch-agent-paste-timeout-notice'
import { PTY_PRECONNECT_INPUT_MAX_CODE_UNITS } from '../../pty-transport/input/pty-preconnect-input-buffer'
import {
  writeTerminalPastePtyInput,
  writeTerminalPastePtyInputBatch
} from '../../input/paste/terminal-pty-paste-writer'
import { findColdRestoreResumeSource } from './cold-restore-resume-startup'
import { paneHasStartupWork, type PaneHasStartupWorkSession } from '../pane-transport-options'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneStartupDraft } from '../pane-session-field-groups'
import { appendTypedDraftText } from '../../input/draft/typed-draft-text'

type DraftPhase = 'capturing' | 'delivering' | 'closed'

export type AgentPreReadyTypedDraft = {
  captureAgentPreReadyInput: (data: string, wasUserInput: boolean) => boolean
  onAgentPreReadyDraftPtyBound: (ptyId: string, freshSpawn: boolean) => void
  discardAgentPreReadyDraft: () => void
}

type AgentPreReadyTypedDraftSession = PaneHasStartupWorkSession &
  AgentPreReadyTypedDraft &
  PaneStartupDraft &
  Pick<
    ConnectPanePtySession,
    | 'transportOptions'
    | 'resolveExpectedLaunchTuiAgent'
    | 'requestRecoveryForUndeliverableInput'
    | 'startupDraftPasteAttempted'
  >

export function installAgentPreReadyTypedDraft(session: AgentPreReadyTypedDraftSession): void {
  let phase: DraftPhase = 'capturing'
  let draft = ''
  let liveInputSinceBind = false
  let agent: TuiAgent | null | undefined

  const resolveAgent = (): TuiAgent | null => {
    if (agent === undefined) {
      const state = useAppStore.getState()
      // Why not paired panes: their transport already holds and delivers type-ahead itself.
      agent =
        !session.runtimeEnvironmentId &&
        !session.transportOptions?.bufferInputUntilConnect &&
        paneHasStartupWork(session)
          ? ((session.paneStartup
              ? (session.startupDraftAgent ?? session.resolveExpectedLaunchTuiAgent())
              : null) ??
            findColdRestoreResumeSource(session, state)?.agent ??
            null)
          : null
    }
    return agent ?? null
  }

  // Why seeded: a deferred split with agent startup used to flush handed-off keys at bind.
  for (const entry of session.deps.preconnectInput ?? []) {
    if (entry.inputKind === 'driving' && resolveAgent()) {
      draft = appendTypedDraftText(draft, entry.data, PTY_PRECONNECT_INPUT_MAX_CODE_UNITS)
    }
  }

  session.captureAgentPreReadyInput = (data: string, wasUserInput: boolean): boolean => {
    if (!resolveAgent()) {
      return false
    }
    if (session.transport.getPtyId() !== null) {
      // Why always live: a trust or permission prompt on screen must take the user's keys.
      liveInputSinceBind ||= wasUserInput
      if (phase === 'capturing') {
        // Capture only before first bind; later unbinds leave input holding/delivery to the host.
        phase = draft === '' ? 'closed' : 'delivering'
      }
      return false
    }
    if (phase !== 'capturing') {
      return false
    }
    if (wasUserInput) {
      draft = appendTypedDraftText(draft, data, PTY_PRECONNECT_INPUT_MAX_CODE_UNITS)
      // Why: a connect hung past its grace still needs typing to arm recovery; its guards stay quiet before then.
      session.requestRecoveryForUndeliverableInput()
    }
    // Pre-bind focus reports have no terminal to reach.
    return true
  }

  const dropDraft = (draftAgent: TuiAgent): void => {
    const droppedText = draft
    draft = ''
    phase = 'closed'
    if (droppedText !== '' && !session.disposed) {
      createPasteReadinessTimeoutNotice({
        worktreeId: session.deps.worktreeId,
        tabId: session.deps.tabId,
        agent: draftAgent,
        submitted: false,
        droppedText
      }).onTimeout()
    }
  }

  /** Runs under the terminal's input lock, where no paste can start to wait for its shell. */
  const pasteDraft = async (ptyId: string, draftAgent: TuiAgent): Promise<void> => {
    if (draft === '' || session.disposed || session.transport.getPtyId() !== ptyId) {
      session.discardAgentPreReadyDraft()
      return
    }
    const status = useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)?.state
    // Why drop: the user is already driving the screen, or a prompt is waiting on an answer.
    if (
      liveInputSinceBind ||
      status === 'blocked' ||
      status === 'waiting' ||
      // The draft would queue behind a held paste, which itself waits for this lock.
      session.transport.hasUndeliveredInput?.()
    ) {
      dropDraft(draftAgent)
      return
    }
    const text = draft
    draft = ''
    phase = 'closed'
    // Why merge: a launch-time draft not yet pasted sends both as one, in typing order.
    if (session.ownsStartupDraftPaste && !session.startupDraftPasteAttempted) {
      session.startupDraftPrompt = joinDraftText(session.startupDraftPrompt, text)
      return
    }
    await sendAgentDraftPasteContentNow(
      ptyId,
      text,
      'driving',
      (data) => writeTerminalPastePtyInput(session.transport, data, 'driving'),
      session.transport.sendInputBatchAccepted
        ? (chunks) => writeTerminalPastePtyInputBatch(session.transport, chunks, 'driving')
        : undefined
    ).catch(() => null)
  }

  session.onAgentPreReadyDraftPtyBound = (ptyId: string, freshSpawn: boolean): void => {
    if (phase !== 'capturing') {
      return
    }
    const draftAgent = resolveAgent()
    if (!draftAgent || draft === '') {
      draft = ''
      phase = 'closed'
      return
    }
    liveInputSinceBind = false
    phase = 'delivering'
    if (!freshSpawn) {
      // An attached pane may still be at the shell; pasting now would prefix its pending launch command.
      dropDraft(draftAgent)
      return
    }
    void waitForAgentDraftInputReady(
      ptyId,
      resolveDraftPasteReadyTimeoutMs(draftAgent),
      TUI_AGENT_CONFIG[draftAgent].draftPasteReadySignal ?? 'render-quiet-after-bracketed-paste'
    ).then((ready) =>
      ready
        ? runTerminalPtyInputTransaction(ptyId, () => pasteDraft(ptyId, draftAgent))
        : dropDraft(draftAgent)
    )
  }

  session.discardAgentPreReadyDraft = (): void => {
    draft = ''
    phase = 'closed'
  }
}

function joinDraftText(existing: string | null, typed: string): string {
  if (!existing) {
    return typed
  }
  return /\s$/.test(existing) ? `${existing}${typed}` : `${existing} ${typed}`
}
