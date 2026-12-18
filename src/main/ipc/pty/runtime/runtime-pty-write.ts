import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { ptyOwnership } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'
import type { PtyIpcSession } from '../session'
import {
  writeRefused,
  writeUnverifiable,
  isSettledWrite,
  type WriteSettlement
} from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import {
  isDrivingInputKind,
  type TerminalInputKind
} from '../../../../shared/terminal/input/terminal-input-kind'

type RuntimeWriteDeps = Pick<PtyIpcSession, 'runtime' | 'inputQueue'>

export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  canDispatch?: () => boolean,
  afterWait?: () => Promise<boolean>
): boolean | Promise<boolean>
export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  options: { waitForSettlement: true; canDispatch?: () => boolean },
  afterWait?: () => Promise<boolean>
): WriteSettlement | Promise<WriteSettlement>
export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  options?: { waitForSettlement: true; canDispatch?: () => boolean } | (() => boolean),
  afterWait?: () => Promise<boolean>
): boolean | Promise<boolean> | WriteSettlement | Promise<WriteSettlement> {
  const settle = typeof options === 'object' && options.waitForSettlement
  const provider = tryGetProviderForPty(ptyId)
  if (!provider) {
    return settle ? writeRefused('provider_unavailable') : false
  }
  const observeAcceptedInput = (): void => {
    if (isDrivingInputKind(inputKind) && ptyOwnership.get(ptyId) === LOCAL_EXECUTION_HOST_ID) {
      deps.runtime?.observeClaudeTerminalEvidence?.(ptyId, { kind: 'input', data })
      deps.runtime?.noteRuntimeTerminalInput?.(ptyId)
    }
  }
  const executeSettled = (): WriteSettlement | Promise<WriteSettlement> => {
    // Refuse unsupported settlement before effects; fire-and-forget acceptance cannot clear durable mailbox reservations.
    if (!provider.writeWithSettlement) {
      return writeRefused('provider_cannot_settle')
    }
    if (typeof options === 'object' && options.canDispatch && !options.canDispatch()) {
      return writeRefused('transport_rejected_before_handoff')
    }
    deps.runtime?.terminalRunFacts?.recordInput(ptyId, inputKind, data)
    try {
      const result = provider.writeWithSettlement(ptyId, data)
      const observe = (settlement: WriteSettlement): WriteSettlement => {
        if (settlement.outcome === 'accepted') {
          observeAcceptedInput()
        }
        return settlement
      }
      return isSettledWrite(result) ? observe(result) : result.then(observe)
    } catch {
      // A synchronous throw cannot prove the transport took nothing.
      return writeUnverifiable('provider_threw_after_handoff', true)
    }
  }
  const executeFireAndForget = (): boolean => {
    if (typeof options === 'function' && !options()) {
      return false
    }
    deps.runtime?.terminalRunFacts?.recordInput(ptyId, inputKind, data)
    try {
      const accepted = provider.write(ptyId, data) !== false
      if (accepted) {
        observeAcceptedInput()
      }
      return accepted
    } catch {
      return false
    }
  }

  if (settle) {
    return deps.inputQueue.run(
      ptyId,
      executeSettled,
      () => writeRefused('provider_unavailable'),
      undefined,
      afterWait
    )
  }
  return deps.inputQueue.run(ptyId, executeFireAndForget, () => false, undefined, afterWait)
}
