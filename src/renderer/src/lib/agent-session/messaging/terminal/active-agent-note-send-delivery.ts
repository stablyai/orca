import type { RuntimeTerminalSend } from '../../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { RuntimeTerminalSummary } from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getUtf8ByteLength } from '../../../../../../shared/text/utf8-byte-limits'
import {
  sanitizeBracketedPasteText as sanitizeTerminalPasteText,
  BRACKETED_PASTE_START as BRACKETED_PASTE_BEGIN,
  BRACKETED_PASTE_END
} from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import '../paste/agent-paste-draft'
import {
  resolvePasteIngestHostPlatform,
  waitForAgentPasteEnterDelay
} from '../paste/agent-paste-enter-delay'
import {
  resolveRemotePtyOwnerMachine,
  type RemotePtyOwnerMachine
} from '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform'
import type { ActiveAgentNotesSendResult } from './active-agent-note-send-result'
import {
  ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS,
  getTerminalAgentSendReadiness,
  isRuntimeTerminalNotWritable,
  isRuntimeTerminalUnavailable
} from './active-agent-terminal-send-readiness'
import { codeForReadinessStatus, runtimeFailureCode } from './active-agent-note-send-diagnostics'

const ORCA_DESKTOP_TERMINAL_CLIENT = { id: 'orca-desktop', type: 'desktop' as const }

export async function sendPromptWithLegacyCombinedSend(
  runtimeTarget: Parameters<typeof callRuntimeRpc>[0],
  terminalHandle: string,
  prompt: string,
  submit = true
): Promise<ActiveAgentNotesSendResult> {
  try {
    const { send } = await callRuntimeRpc<{ send: RuntimeTerminalSend }>(
      runtimeTarget,
      'terminal.send',
      {
        terminal: terminalHandle,
        text: prompt,
        enter: submit,
        client: ORCA_DESKTOP_TERMINAL_CLIENT
      },
      { timeoutMs: ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS }
    )
    return send.accepted
      ? { status: 'sent' }
      : { status: 'not-writable', code: 'terminal-send-refused' }
  } catch (error) {
    if (isRuntimeTerminalUnavailable(error)) {
      return {
        status: 'no-active-terminal',
        code: runtimeFailureCode(error) ?? 'runtime-unverifiable'
      }
    }
    if (isRuntimeTerminalNotWritable(error)) {
      return { status: 'not-writable', code: 'terminal_not_writable' }
    }
    throw error
  }
}

export async function sendPromptWithGuardedPasteAndEnter(
  runtimeTarget: Parameters<typeof callRuntimeRpc>[0],
  terminal: Pick<RuntimeTerminalSummary, 'handle' | 'executionHostId'>,
  prompt: string,
  options: {
    allowLegacyFallback: boolean
    submit?: boolean
    /** Rechecks renderer-side send permission after the paste wait; a failure skips Enter. */
    recheckSendPermission?: () => ActiveAgentNotesSendResult | null
  }
): Promise<ActiveAgentNotesSendResult> {
  const terminalHandle = terminal.handle
  const initialAgentStatus = await getTerminalAgentSendReadiness(
    runtimeTarget,
    terminalHandle,
    options
  )
  if (
    initialAgentStatus.status !== 'sendable' &&
    !(initialAgentStatus.status === 'no-agent' && initialAgentStatus.supportsGuardedSend)
  ) {
    return {
      status: initialAgentStatus.status,
      code: initialAgentStatus.code ?? codeForReadinessStatus(initialAgentStatus.status)
    }
  }

  const pastePayload = `${BRACKETED_PASTE_BEGIN}${sanitizeTerminalPasteText(prompt)}${BRACKETED_PASTE_END}`
  try {
    const { send } = await callRuntimeRpc<{ send: RuntimeTerminalSend }>(
      runtimeTarget,
      'terminal.send',
      {
        terminal: terminalHandle,
        text: pastePayload,
        requireAgentStatus: 'sendable',
        client: ORCA_DESKTOP_TERMINAL_CLIENT
      },
      { timeoutMs: ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS }
    )
    if (!send.accepted) {
      if (send.refusedReason === 'permission') {
        return { status: 'permission', code: 'terminal-send-permission' }
      }
      if (send.refusedReason === 'approval-unseen') {
        return { status: 'approval-unseen', code: 'terminal-send-approval-unseen' }
      }
      if (send.refusedReason === 'no-agent') {
        return { status: 'no-agent', code: 'no-agent' }
      }
      return { status: 'not-writable', code: 'terminal-send-refused' }
    }
  } catch (error) {
    if (isRuntimeTerminalUnavailable(error)) {
      return {
        status: 'no-active-terminal',
        code: runtimeFailureCode(error) ?? 'runtime-unverifiable'
      }
    }
    if (isRuntimeTerminalNotWritable(error)) {
      return { status: 'not-writable', code: 'terminal_not_writable' }
    }
    throw error
  }

  // Without submit the pasted text waits, editable, in the agent's input (Add to chat).
  if (options.submit === false) {
    return { status: 'sent' }
  }
  await waitForAgentPasteEnterDelay(
    resolvePasteIngestHostPlatform(pasteIngestMachine(runtimeTarget, terminal)),
    getUtf8ByteLength(pastePayload)
  )
  try {
    const submitAgentStatus = await getTerminalAgentSendReadiness(
      runtimeTarget,
      terminalHandle,
      options
    )
    if (submitAgentStatus.status !== 'sendable') {
      return {
        status: 'partial-submit-failed',
        code: submitAgentStatus.code ?? 'submit-readiness-lost'
      }
    }
  } catch (error) {
    if (isRuntimeTerminalUnavailable(error)) {
      return {
        status: 'partial-submit-failed',
        code: runtimeFailureCode(error) ?? 'submit-terminal-unavailable'
      }
    }
    throw error
  }
  const sendPermissionFailure = options.recheckSendPermission?.()
  if (sendPermissionFailure) {
    return sendPermissionFailure
  }

  try {
    const { send } = await callRuntimeRpc<{ send: RuntimeTerminalSend }>(
      runtimeTarget,
      'terminal.send',
      {
        terminal: terminalHandle,
        enter: true,
        requireAgentStatus: 'sendable',
        client: ORCA_DESKTOP_TERMINAL_CLIENT
      },
      { timeoutMs: ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS }
    )
    return send.accepted
      ? { status: 'sent' }
      : { status: 'partial-submit-failed', code: 'submit-send-refused' }
  } catch (error) {
    if (isRuntimeTerminalUnavailable(error) || isRuntimeTerminalNotWritable(error)) {
      return { status: 'partial-submit-failed', code: 'submit-send-error' }
    }
    throw error
  }
}

/** The PTY's own machine: a paired server's SSH target is not the server; older hosts omit the host id. */
function pasteIngestMachine(
  runtimeTarget: Parameters<typeof callRuntimeRpc>[0],
  terminal: Pick<RuntimeTerminalSummary, 'executionHostId'>
): RemotePtyOwnerMachine | null {
  const environmentId = runtimeTarget.kind === 'environment' ? runtimeTarget.environmentId : null
  return resolveRemotePtyOwnerMachine(
    {
      executionHostId: terminal.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
      runtimeEnvironmentId: environmentId
    },
    { getRuntimeEnvironmentId: () => environmentId }
  )
}
