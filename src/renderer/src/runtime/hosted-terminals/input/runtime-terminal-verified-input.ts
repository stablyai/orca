import type { TerminalInputKind } from '../../../../../shared/terminal/input/terminal-input-kind'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'
import { isTerminalInputTooLargeWithDeferredMeasurement } from '../../../../../shared/terminal/input/terminal-input'
import { readTerminalSendAcknowledgment } from '../../../../../shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import { classifyTerminalProcessInspectionFailure } from '../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { getRemoteRuntimePtyOwner } from '../identity/remote-runtime-pty-owner'
import type { RemotePtyOwner } from '../streams/runtime-terminal-data-subscription'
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
    owner?: RemotePtyOwner
    isCancelled?: () => boolean
    onAdmitted?: () => void
  }
): Promise<boolean> {
  const tooLarge = isTerminalInputTooLargeWithDeferredMeasurement(data)
  if (typeof tooLarge === 'boolean' ? tooLarge : await tooLarge) {
    return false
  }
  if (inputKind === 'driving') {
    // Native chat controls and other runtime writes are user input too; they hold atlas rebuilds like typing.
    noteTerminalWebglAtlasTyping()
  }
  if (options?.isCancelled?.() || (options?.owner && !options.owner.isCurrent())) {
    return false
  }
  const owner = options?.owner ?? getRemoteRuntimePtyOwner(ptyId)
  if (!owner) {
    let accepted: boolean
    if (!options?.requireWriteSettlement && isOwnershipReleaseHeld(ptyId)) {
      options?.onAdmitted?.()
      accepted = await writeAcceptedPtyOrHoldDuringRelease(ptyId, data, inputKind)
    } else if (isPtyDetachedFromWindow(ptyId)) {
      return false
    } else if (options?.requireWriteSettlement) {
      // Only the provider options cross IPC. Renderer cancellation and admission stay local.
      options?.onAdmitted?.()
      accepted = await window.api.pty.writeAccepted(ptyId, data, inputKind, {
        requireWriteSettlement: true,
        requireStartupDialog: options.requireStartupDialog
      })
    } else {
      // Direct SSH refuses this write unsent; its input leaves with the fallback below.
      const isDirectSsh = parseAppSshPtyId(ptyId) !== null
      if (!isDirectSsh) {
        options?.onAdmitted?.()
      }
      accepted = await window.api.pty.writeAccepted(ptyId, data, inputKind)
      if (!accepted) {
        if (options?.isCancelled?.() || isPtyDetachedFromWindow(ptyId)) {
          return false
        }
        if (isDirectSsh) {
          options?.onAdmitted?.()
        }
        if (isOwnershipReleaseHeld(ptyId)) {
          accepted = await writeAcceptedPtyOrHoldDuringRelease(ptyId, data, inputKind)
        } else if (window.api.pty.onReconnected && !isDirectSsh) {
          return false
        } else {
          // Direct SSH can only use the fire-and-forget fallback.
          window.api.pty.write(ptyId, data, inputKind)
          accepted = true
        }
      }
    }
    if (accepted) {
      recordRuntimeTerminalInputForPtyId(ptyId)
    }
    return accepted
  }

  const { target, terminal } = owner
  try {
    const result = await callRuntimeRpc(
      target,
      'terminal.send',
      {
        terminal,
        text: data,
        client: DESKTOP_RUNTIME_CLIENT,
        // Agent-directed writes only: a chat pane whose agent is gone refuses them instead of typing into its shell.
        chatInput: true,
        ...(options?.requireWriteSettlement ? { requireWriteSettlement: true } : {}),
        ...(options?.requireStartupDialog !== undefined
          ? { requireStartupDialog: options.requireStartupDialog }
          : {})
      },
      {
        timeoutMs: 15_000,
        beforeSend: () => {
          if (options?.isCancelled?.()) {
            throw new DOMException('Terminal input canceled', 'AbortError')
          }
          options?.onAdmitted?.()
        }
      }
    )
    if (result.send.accepted === true) {
      recordRuntimeTerminalInputForPtyId(ptyId)
    }
    const acknowledgment = readTerminalSendAcknowledgment(result)
    if (acknowledgment === 'unverifiable') {
      throw new Error('PTY write acknowledgment unavailable')
    }
    return acknowledgment === 'accepted'
  } catch (error) {
    if (classifyTerminalProcessInspectionFailure(error) === 'terminal_gone') {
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
  if (!getRemoteRuntimePtyOwner(ptyId) && isOwnershipReleaseHeld(ptyId)) {
    const accepted = await writeAcceptedPtyBatchOrHoldDuringRelease(ptyId, chunks, inputKind)
    if (accepted) {
      recordRuntimeTerminalInputForPtyId(ptyId)
    }
    return accepted
  }
  for (const chunk of chunks) {
    if (!(await sendRuntimePtyInputVerified(ptyId, chunk, inputKind))) {
      return false
    }
  }
  return true
}
