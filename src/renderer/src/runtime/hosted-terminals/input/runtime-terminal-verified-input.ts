import type { TerminalChatWrite } from '../../../../../shared/terminal/input/terminal-ordered-input'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import type { RuntimeTerminalSend } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { TerminalInputKind } from '../../../../../shared/terminal/input/terminal-input-kind'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'
import { isTerminalInputTooLargeWithDeferredMeasurement } from '../../../../../shared/terminal/input/terminal-input'
import { readTerminalSendAcknowledgment } from '../../../../../shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import { classifyTerminalProcessInspectionFailure } from '../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { isRuntimeEnvironmentPairingChangedError } from '../../rpc/environment-revisions/runtime-environment-pairing-refresh'
import { captureRuntimePtyPairing } from '../identity/runtime-pty-pairing'
import { recordRuntimeTerminalInputForPtyId } from './runtime-terminal-input-recording'
import {
  isOwnershipReleaseHeld,
  isPtyDetachedFromWindow,
  writeAcceptedPtyBatchOrHoldDuringRelease,
  writeAcceptedPtyOrHoldDuringRelease
} from '../../window-ownership/pty-ownership-release-hold'

const DESKTOP_RUNTIME_CLIENT = { id: 'orca-desktop', type: 'desktop' } as const

/**
 * True means accepted, false means refusal. `requireWriteSettlement` asks the local provider or a
 * current host for its acknowledgment; a lost one rejects.
 */
export async function sendRuntimePtyInputVerified(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  options?: {
    requireWriteSettlement?: true
    requireStartupDialog?: string
    admissionSignal?: AbortSignal
    chatWriteForStatus?: (status: RuntimeStatus | null) => TerminalChatWrite | undefined
  },
  pairing = captureRuntimePtyPairing(ptyId),
  beforeSend?: () => void
): Promise<boolean> {
  const tooLarge = isTerminalInputTooLargeWithDeferredMeasurement(data)
  if (typeof tooLarge === 'boolean' ? tooLarge : await tooLarge) {
    return false
  }
  if (inputKind === 'driving') {
    // Native chat controls and other runtime writes are user input too; they hold atlas rebuilds like typing.
    noteTerminalWebglAtlasTyping()
  }
  if (!pairing) {
    beforeSend?.()
    if (!options?.requireWriteSettlement && isOwnershipReleaseHeld(ptyId)) {
      const accepted = await writeAcceptedPtyOrHoldDuringRelease(ptyId, data, inputKind)
      if (accepted) {
        recordRuntimeTerminalInputForPtyId(ptyId)
      }
      return accepted
    }
    if (isPtyDetachedFromWindow(ptyId)) {
      return false
    }
    if (options?.requireWriteSettlement) {
      // Why: an answer that dismisses its card must not fall back to an unacknowledged write.
      const accepted = await window.api.pty.writeAccepted(ptyId, data, inputKind, options)
      if (accepted) {
        recordRuntimeTerminalInputForPtyId(ptyId)
      }
      return accepted
    }
    const accepted = await window.api.pty.writeAccepted(ptyId, data, inputKind)
    if (!accepted) {
      // Never fall back to a dropped fire-and-forget write once this window detached from the PTY.
      if (isPtyDetachedFromWindow(ptyId)) {
        return false
      }
      beforeSend?.()
      if (isOwnershipReleaseHeld(ptyId)) {
        const heldAccepted = await writeAcceptedPtyOrHoldDuringRelease(ptyId, data, inputKind)
        if (heldAccepted) {
          recordRuntimeTerminalInputForPtyId(ptyId)
        }
        return heldAccepted
      }
      window.api.pty.write(ptyId, data, inputKind)
      // SSH/local fallback writes are fire-and-forget; boolean advances UX while hook telemetry proves actual turns.
      recordRuntimeTerminalInputForPtyId(ptyId)
      return true
    }
    recordRuntimeTerminalInputForPtyId(ptyId)
    return accepted
  }

  const { target, terminal } = pairing
  try {
    const params = {
      terminal,
      text: data,
      client: DESKTOP_RUNTIME_CLIENT,
      ...(options?.requireWriteSettlement ? { requireWriteSettlement: true } : {}),
      ...(options?.requireStartupDialog !== undefined
        ? { requireStartupDialog: options.requireStartupDialog }
        : {})
    }
    const select = options?.chatWriteForStatus
    const result = await callRuntimeRpc<{ send: RuntimeTerminalSend }>(
      target,
      'terminal.send',
      params,
      {
        admissionSignal: options?.admissionSignal,
        paramsForStatus: select
          ? (status) => {
              const chatWrite = select(status)
              return chatWrite ? { ...params, chatWrite } : params
            }
          : undefined,
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: pairing.revision,
        beforeSend: () => {
          pairing.assertCurrent()
          beforeSend?.()
        }
      }
    )
    if (result.send.accepted === true) {
      recordRuntimeTerminalInputForPtyId(ptyId)
    }
    const acknowledgment = readTerminalSendAcknowledgment(result)
    if (
      acknowledgment === 'unverifiable' ||
      (acknowledgment === 'refused' && result.send.bytesWritten > 0)
    ) {
      throw new Error('PTY write acknowledgment unavailable')
    }
    return acknowledgment === 'accepted'
  } catch (error) {
    if (
      (error instanceof RuntimeRpcCallError && error.code === 'terminal_not_writable') ||
      isRuntimeEnvironmentPairingChangedError(error) ||
      classifyTerminalProcessInspectionFailure(error) === 'terminal_gone'
    ) {
      return false
    }
    throw error
  }
}

/** Keep a multi-chunk local write transaction together in one held batch so detach cannot split it. */
export async function sendRuntimePtyInputBatchVerified(
  ptyId: string,
  chunks: readonly string[],
  inputKind: TerminalInputKind
): Promise<boolean> {
  if (isPtyDetachedFromWindow(ptyId)) {
    return false
  }
  if (inputKind === 'driving') {
    noteTerminalWebglAtlasTyping()
  }
  const pairing = captureRuntimePtyPairing(ptyId)
  if (!pairing && isOwnershipReleaseHeld(ptyId)) {
    const accepted = await writeAcceptedPtyBatchOrHoldDuringRelease(ptyId, chunks, inputKind)
    if (accepted) {
      recordRuntimeTerminalInputForPtyId(ptyId)
    }
    return accepted
  }
  for (const chunk of chunks) {
    if (!(await sendRuntimePtyInputVerified(ptyId, chunk, inputKind, undefined, pairing))) {
      return false
    }
  }
  return true
}
