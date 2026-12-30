import { isTerminalInputTooLargeWithDeferredMeasurement } from '../../../../../shared/terminal/input/terminal-input'
import { recordRuntimeTerminalInputForPtyId } from './runtime-terminal-input-recording'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { getRemoteRuntimePtyOwner } from '../identity/remote-runtime-pty-owner'
import type { RemotePtyOwner } from '../streams/runtime-terminal-data-subscription'
import type { TerminalInputKind } from '../../../../../shared/terminal/input/terminal-input-kind'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'
import { captureOwnershipHeldInput } from '../../window-ownership/pty-ownership-release-hold'

const DESKTOP_RUNTIME_CLIENT = { id: 'orca-desktop', type: 'desktop' } as const

export function sendRuntimePtyInput(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  owner?: RemotePtyOwner,
  admissionSignal?: AbortSignal,
  /** Given whether a server accepted this write; never delays it. */
  watchAnswer?: (accepted: Promise<boolean>) => void
): boolean {
  const tooLarge = isTerminalInputTooLargeWithDeferredMeasurement(data)
  if (tooLarge === true) {
    return false
  }
  if (inputKind === 'driving') {
    // Native chat controls and other runtime writes are user input too; they hold atlas rebuilds like typing.
    noteTerminalWebglAtlasTyping()
  }
  if (tooLarge !== false) {
    // Yield before validating/dispatching fire-and-forget paste-sized input to avoid blocking renderer.
    void tooLarge
      .then((resolvedTooLarge) => {
        if (!resolvedTooLarge) {
          sendRuntimePtyInputWithinLimit(
            ptyId,
            data,
            inputKind,
            owner,
            admissionSignal,
            watchAnswer
          )
        }
      })
      .catch(() => {})
    return true
  }
  return sendRuntimePtyInputWithinLimit(ptyId, data, inputKind, owner, admissionSignal, watchAnswer)
}

// Only local writes accept launch kind; terminal.send’s query-reply kind is mobile-only, so host classifies desktop remote writes by bytes.
function sendRuntimePtyInputWithinLimit(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  pinnedOwner?: RemotePtyOwner,
  admissionSignal?: AbortSignal,
  watchAnswer?: (accepted: Promise<boolean>) => void
): boolean {
  if (admissionSignal?.aborted || (pinnedOwner && !pinnedOwner.isCurrent())) {
    return false
  }
  const owner = pinnedOwner ?? getRemoteRuntimePtyOwner(ptyId)
  if (!owner) {
    if (!captureOwnershipHeldInput(ptyId, data, inputKind)) {
      window.api.pty.write(ptyId, data, inputKind)
    }
    recordRuntimeTerminalInputForPtyId(ptyId)
    return true
  }

  const accepted = callRuntimeRpc(
    owner.target,
    'terminal.send',
    { terminal: owner.terminal, text: data, client: DESKTOP_RUNTIME_CLIENT },
    { timeoutMs: 15_000, admissionSignal }
  )
    .then((result) => {
      if (result.send.accepted === true) {
        recordRuntimeTerminalInputForPtyId(ptyId)
      }
      return result.send.accepted === true
    })
    // Mirror can retire handles while xterm flushes final input; next host snapshot reattaches.
    .catch(() => false)
  watchAnswer?.(accepted)
  return true
}
