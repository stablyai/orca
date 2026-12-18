import type {
  RuntimeTerminalSummary,
  RuntimeTerminalWait
} from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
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
const terminalNoteSends = new Set<string>()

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
  // Two note sends to the same pane must not interleave paste and Enter.
  const sendKey = JSON.stringify([runtimeTarget, terminal.handle])
  if (terminalNoteSends.has(sendKey)) {
    return reportNoteSendFailure(
      { status: 'not-ready', code: 'terminal-note-send-in-progress' },
      noteTarget
    )
  }
  terminalNoteSends.add(sendKey)
  try {
    return reportNoteSendFailure(
      await sendPromptToTerminal(runtimeTarget, terminal, trimmedPrompt, {
        timeoutMs: timeoutMs ?? ACTIVE_AGENT_SEND_TIMEOUT_MS,
        allowLegacyFallback: !explicitNoteTarget,
        submit
      }),
      noteTarget
    )
  } finally {
    terminalNoteSends.delete(sendKey)
  }
}

async function sendPromptToTerminal(
  runtimeTarget: RuntimeClientTarget,
  terminal: Pick<RuntimeTerminalSummary, 'handle' | 'executionHostId'>,
  prompt: string,
  options: { timeoutMs: number; allowLegacyFallback: boolean; submit: boolean }
): Promise<ActiveAgentNotesSendResult> {
  const { handle } = terminal
  if (!options.submit && !options.allowLegacyFallback) {
    return sendPromptWithGuardedPasteAndEnter(runtimeTarget, terminal, prompt, options)
  }
  const readiness = await getTerminalAgentSendReadiness(runtimeTarget, handle, options)
  if (
    readiness.status !== 'sendable' &&
    !(
      !options.allowLegacyFallback &&
      readiness.status === 'no-agent' &&
      readiness.supportsGuardedSend
    )
  ) {
    return {
      status: readiness.status,
      code: readiness.code ?? codeForReadinessStatus(readiness.status)
    }
  }
  // PTY acceptance only proves bytes were written, not that a busy TUI will read them as a prompt.
  try {
    const { wait } = await callRuntimeRpc<{ wait: RuntimeTerminalWait }>(
      runtimeTarget,
      'terminal.wait',
      { terminal: handle, for: 'tui-idle', timeoutMs: options.timeoutMs },
      { timeoutMs: options.timeoutMs + 5000 }
    )
    if (wait.status !== 'running') {
      return { status: 'no-active-terminal', code: 'terminal_wait_not_running' }
    }
    if (wait.blockedReason) {
      return { status: 'permission', code: 'terminal_wait_blocked' }
    }
    if (!wait.satisfied) {
      return { status: 'not-ready', code: 'terminal_wait_unsatisfied' }
    }
  } catch (error) {
    if (isRuntimeTerminalUnavailable(error)) {
      return {
        status: 'no-active-terminal',
        code: runtimeFailureCode(error) ?? 'runtime-unverifiable'
      }
    }
    if (isRuntimeTimeout(error)) {
      return { status: 'not-ready', code: 'terminal_wait_timeout' }
    }
    throw error
  }
  const finalReadiness = await getTerminalAgentSendReadiness(runtimeTarget, handle, options)
  if (
    finalReadiness.supportsGuardedSend &&
    (finalReadiness.status === 'sendable' ||
      (!options.allowLegacyFallback && finalReadiness.status === 'no-agent'))
  ) {
    return sendPromptWithGuardedPasteAndEnter(runtimeTarget, terminal, prompt, {
      allowLegacyFallback: false,
      submit: options.submit
    })
  }

  return finalReadiness.status === 'sendable'
    ? sendPromptWithLegacyCombinedSend(runtimeTarget, handle, prompt, options.submit)
    : {
        status: finalReadiness.status,
        code: finalReadiness.code ?? codeForReadinessStatus(finalReadiness.status)
      }
}
