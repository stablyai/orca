import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { managedAgentPolicy } from '../../../../../../shared/orca-profiles/managed-device-policy'
import { useAppStore } from '@/store/index'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { terminalPaneSendRefusal } from '../running-agent-targets'
import {
  findActiveRuntimeTerminal,
  type ActiveTerminalNoteTarget
} from './active-agent-note-target'
import type { ActiveAgentNotesSendResult } from './active-agent-note-send-result'
import { ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS } from './active-agent-terminal-send-readiness'
import { reportNoteSendFailure, runtimeNoteSendFailure } from './active-agent-note-send-diagnostics'
import { sendPromptWithGuardedPasteAndEnter } from './active-agent-note-send-delivery'

import './active-agent-note-send-result'

export async function sendNotesToActiveAgentSession({
  worktreeId,
  prompt,
  noteTarget,
  submit = true
}: {
  worktreeId: string
  prompt: string
  noteTarget: ActiveTerminalNoteTarget
  /** False pastes the prompt into the agent's input and leaves it there unsent. */
  submit?: boolean
}): Promise<ActiveAgentNotesSendResult> {
  try {
    const state = useAppStore.getState()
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
    if (!terminal || (managedAgentPolicy && (!noteTarget.ptyId || !noteTarget.agent))) {
      return reportNoteSendFailure(
        { status: 'no-active-terminal', code: 'no-inventory-match' },
        noteTarget
      )
    }
    if (managedAgentPolicy && !terminal.writable) {
      return reportNoteSendFailure(
        { status: 'not-writable', code: 'terminal_not_writable' },
        noteTarget
      )
    }
    if (managedAgentPolicy && !terminal.incarnationId) {
      return reportNoteSendFailure(
        { status: 'host-update-required', code: 'host-guarded-send-missing' },
        noteTarget
      )
    }
    return reportNoteSendFailure(
      await sendPromptWithGuardedPasteAndEnter(runtimeTarget, terminal, prompt, {
        submit,
        ...(noteTarget.agent && terminal.incarnationId
          ? { expectedAgent: noteTarget.agent, expectedIncarnationId: terminal.incarnationId }
          : {})
      }),
      noteTarget
    )
  } catch (error) {
    return reportNoteSendFailure(runtimeNoteSendFailure(error), noteTarget)
  }
}
