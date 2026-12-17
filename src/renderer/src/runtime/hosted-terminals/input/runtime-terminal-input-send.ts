import { isTerminalInputTooLargeWithDeferredMeasurement } from '../../../../../shared/terminal/input/terminal-input'
import { recordRuntimeTerminalInputForPtyId } from './runtime-terminal-input-recording'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { captureRuntimePtyPairing, type RuntimePtyPairing } from '../identity/runtime-pty-pairing'
import type { TerminalInputKind } from '../../../../../shared/terminal/input/terminal-input-kind'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'
import type { RuntimeTerminalSend } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { captureOwnershipHeldInput } from '../../window-ownership/pty-ownership-release-hold'

const DESKTOP_RUNTIME_CLIENT = { id: 'orca-desktop', type: 'desktop' } as const

export function sendRuntimePtyInput(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  pairing = captureRuntimePtyPairing(ptyId),
  admissionSignal?: AbortSignal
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
          sendRuntimePtyInputWithinLimit(ptyId, data, inputKind, pairing, admissionSignal)
        }
      })
      .catch(() => {})
    return true
  }
  return sendRuntimePtyInputWithinLimit(ptyId, data, inputKind, pairing, admissionSignal)
}

// Only local writes accept launch kind; terminal.send’s query-reply kind is mobile-only, so host classifies desktop remote writes by bytes.
function sendRuntimePtyInputWithinLimit(
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  pairing: RuntimePtyPairing,
  admissionSignal?: AbortSignal
): boolean {
  if (admissionSignal?.aborted) {
    return false
  }
  if (!pairing) {
    if (!captureOwnershipHeldInput(ptyId, data, inputKind)) {
      window.api.pty.write(ptyId, data, inputKind)
    }
    recordRuntimeTerminalInputForPtyId(ptyId)
    return true
  }

  const params = { terminal: pairing.terminal, text: data, client: DESKTOP_RUNTIME_CLIENT }
  void callRuntimeRpc<{ send: RuntimeTerminalSend }>(pairing.target, 'terminal.send', params, {
    timeoutMs: 15_000,
    expectedEnvironmentPairingRevision: pairing.revision,
    admissionSignal,
    paramsForStatus: (status) => {
      pairing.assertCurrent(status?.runtimeId ?? null)
      return params
    },
    beforeSend: pairing.assertCurrent
  })
    .then((result) => {
      if (result.send.accepted === true) {
        recordRuntimeTerminalInputForPtyId(ptyId)
      }
    })
    .catch(() => {
      // Mirror can retire handles while xterm flushes final input; next host snapshot reattaches.
    })
  return true
}
