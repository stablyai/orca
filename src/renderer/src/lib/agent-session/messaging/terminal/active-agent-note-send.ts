import type { RuntimeTerminalWait } from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { terminalPaneSendRefusal } from '../running-agent-targets'
import { findActiveRuntimeTerminal, getActiveTerminalNoteTarget } from './active-agent-note-target'
import type { ActiveTerminalNoteTarget } from './active-agent-note-target'
import type { ActiveAgentNotesSendResult } from './active-agent-note-send-result'
import {
  ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS,
  getTerminalAgentSendReadiness,
  isRuntimeTerminalUnavailable,
  isRuntimeTimeout
} from './active-agent-terminal-send-readiness'
import {
  codeForReadinessStatus,
  reportNoteSendFailure,
  runtimeFailureCode,
  runtimeFailureFallbackCode
} from './active-agent-note-send-diagnostics'
import {
  sendPromptWithGuardedPasteAndEnter,
  sendPromptWithLegacyCombinedSend
} from './active-agent-note-send-delivery'

import './active-agent-note-send-result'

const ACTIVE_AGENT_SEND_TIMEOUT_MS = 8000

export async function sendNotesToActiveAgentSession(args: {
  worktreeId: string
  prompt: string
  noteTarget?: ActiveTerminalNoteTarget
  timeoutMs?: number
  /** False pastes the prompt into the agent's input and leaves it there unsent. */
  submit?: boolean
}): Promise<ActiveAgentNotesSendResult> {
  try {
    return await sendNotesToActiveAgentSessionInternal(args)
  } catch (error) {
    return reportNoteSendFailure(
      { status: 'status-unavailable', code: runtimeFailureFallbackCode(error) },
      args.noteTarget ?? null
    )
  }
}
async function sendNotesToActiveAgentSessionInternal({
  worktreeId,
  prompt,
  noteTarget: explicitNoteTarget,
  timeoutMs,
  submit = true
}: {
  worktreeId: string
  prompt: string
  noteTarget?: ActiveTerminalNoteTarget
  timeoutMs?: number
  submit?: boolean
}): Promise<ActiveAgentNotesSendResult> {
  const trimmedPrompt = prompt.trim()
  if (!trimmedPrompt) {
    return { status: 'empty', code: 'empty' }
  }
  const state = useAppStore.getState()
  const noteTarget = explicitNoteTarget ?? getActiveTerminalNoteTarget(state, worktreeId)
  if (!noteTarget) {
    return reportNoteSendFailure({ status: 'no-active-terminal', code: 'no-note-target' }, null)
  }
  // Checked before any write: an older host's guard can't see these agents' approval menus.
  const refusal = terminalPaneSendRefusal(state, worktreeId, noteTarget.tabId, noteTarget.leafId)
  if (refusal) {
    return reportNoteSendFailure(
      refusal === 'Agent may be waiting for approval'
        ? { status: 'approval-unseen', code: 'terminal-send-approval-unseen' }
        : { status: 'host-update-required', code: 'host-send-approval-guard-missing' },
      noteTarget
    )
  }
  const recheckSendPermission = (): ActiveAgentNotesSendResult | null => {
    const refusal = terminalPaneSendRefusal(
      useAppStore.getState(),
      worktreeId,
      noteTarget.tabId,
      noteTarget.leafId
    )
    if (!refusal) {
      return null
    }
    return {
      status: 'partial-submit-failed',
      code:
        refusal === 'Agent may be waiting for approval'
          ? 'terminal-send-approval-unseen'
          : 'host-send-approval-guard-missing'
    }
  }
  const runtimeTarget = runtimeTargetForOwnerEnvironment(
    runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  )
  const terminal = await findActiveRuntimeTerminal(
    runtimeTarget,
    worktreeId,
    noteTarget,
    ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS
  )
  if (!terminal) {
    return reportNoteSendFailure(
      { status: 'no-active-terminal', code: 'no-inventory-match' },
      noteTarget
    )
  }
  if (explicitNoteTarget) {
    return reportNoteSendFailure(
      await sendPromptToExplicitAgentTarget(
        runtimeTarget,
        terminal,
        trimmedPrompt,
        submit,
        recheckSendPermission
      ),
      noteTarget
    )
  }
  const effectiveTimeoutMs = timeoutMs ?? ACTIVE_AGENT_SEND_TIMEOUT_MS
  const initialAgentStatus = await getTerminalAgentSendReadiness(runtimeTarget, terminal.handle, {
    allowLegacyFallback: true
  })
  if (initialAgentStatus.status !== 'sendable') {
    return reportNoteSendFailure(
      {
        status: initialAgentStatus.status,
        code: initialAgentStatus.code ?? codeForReadinessStatus(initialAgentStatus.status)
      },
      noteTarget
    )
  }
  try {
    const { wait } = await callRuntimeRpc<{ wait: RuntimeTerminalWait }>(
      runtimeTarget,
      'terminal.wait',
      { terminal: terminal.handle, for: 'tui-idle', timeoutMs: effectiveTimeoutMs },
      { timeoutMs: effectiveTimeoutMs + 5000 }
    )
    if (wait.status !== 'running') {
      return reportNoteSendFailure(
        { status: 'no-active-terminal', code: 'terminal_wait_not_running' },
        noteTarget
      )
    }
    if (wait.blockedReason) {
      return reportNoteSendFailure(
        { status: 'permission', code: 'terminal_wait_blocked' },
        noteTarget
      )
    }
    if (!wait.satisfied) {
      return reportNoteSendFailure(
        { status: 'not-ready', code: 'terminal_wait_unsatisfied' },
        noteTarget
      )
    }
  } catch (error) {
    if (isRuntimeTerminalUnavailable(error)) {
      return reportNoteSendFailure(
        { status: 'no-active-terminal', code: runtimeFailureCode(error) ?? 'runtime-unverifiable' },
        noteTarget
      )
    }
    if (isRuntimeTimeout(error)) {
      return reportNoteSendFailure(
        { status: 'not-ready', code: 'terminal_wait_timeout' },
        noteTarget
      )
    }
    throw error
  }
  const finalAgentStatus = await getTerminalAgentSendReadiness(runtimeTarget, terminal.handle, {
    allowLegacyFallback: true
  })
  if (finalAgentStatus.status !== 'sendable') {
    return reportNoteSendFailure(
      {
        status: finalAgentStatus.status,
        code: finalAgentStatus.code ?? codeForReadinessStatus(finalAgentStatus.status)
      },
      noteTarget
    )
  }

  if (finalAgentStatus.supportsGuardedSend) {
    return reportNoteSendFailure(
      await sendPromptWithGuardedPasteAndEnter(runtimeTarget, terminal, trimmedPrompt, {
        allowLegacyFallback: false,
        submit,
        recheckSendPermission
      }),
      noteTarget
    )
  }

  return reportNoteSendFailure(
    await sendPromptWithLegacyCombinedSend(runtimeTarget, terminal.handle, trimmedPrompt, submit),
    noteTarget
  )
}

async function sendPromptToExplicitAgentTarget(
  runtimeTarget: RuntimeClientTarget,
  terminal: Parameters<typeof sendPromptWithGuardedPasteAndEnter>[1],
  prompt: string,
  submit: boolean,
  recheckSendPermission: () => ActiveAgentNotesSendResult | null
): Promise<ActiveAgentNotesSendResult> {
  return await sendPromptWithGuardedPasteAndEnter(runtimeTarget, terminal, prompt, {
    allowLegacyFallback: false,
    submit,
    recheckSendPermission
  })
}
