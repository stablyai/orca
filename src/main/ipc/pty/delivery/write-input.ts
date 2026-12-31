import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import type { InputAck, InputReply, NumberedInput } from '#shared/terminal/input/numbered-input'
import {
  isTerminalInputPaused,
  TerminalInputPausedError
} from '../../../runtime/terminal/input/terminal-input-admission'
import type { PtyIpcEvent } from '../../../runtime/terminal/pty/pty-host-bindings'
import type { PtyWindowHolderRegistry } from './pty-window-holder'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { isPtyWriteUnavailableError } from '../../../providers/pty/write-unavailable-error'
import {
  isTerminalInputTooLargeWithDeferredMeasurement,
  iterateTerminalInputChunks,
  TERMINAL_INPUT_CHUNK_MAX_BYTES
} from '#shared/terminal/input/terminal-input'
import { ptyIncarnationById, ptyOwnership } from '../../../providers/pty/ownership-state'
import { tryGetProviderForPty } from '../../../providers/pty/registry'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import {
  interactiveOutputCharsByPty,
  lastInputAtByPty
} from '../../../pty/delivery/visibility-state'
import {
  isSettledWrite,
  type WriteSettlement
} from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'

type Verification = boolean | 'typing' | 'numbered'

export type PtyWritePayload = Partial<NumberedInput> & {
  id: string
  data: string
  inputKind: TerminalInputKind
  requireWriteSettlement?: true | 'typing'
  /** The startup-dialog card this choice was clicked on; refused unless the screen still reads as it. */
  requireStartupDialog?: string
}
type PtyViewportClaimPayload = { id: string; cols: number; rows: number }

/** The shell a window may number input for; undefined while the terminal service cannot. */
export function numberedInputShell(id: string): string | undefined {
  return isDesktopCoreOwnerBackend() &&
    ptyOwnership.get(id) === LOCAL_EXECUTION_HOST_ID &&
    tryGetProviderForPty(id)?.supportsNumberedInput?.(id)
    ? ptyIncarnationById.get(id)
    : undefined
}

function forwardNumbered(
  args: PtyWritePayload & NumberedInput,
  reply: InputReply,
  note: (args: PtyWritePayload) => void,
  holders: PtyWindowHolderRegistry,
  runtime?: OrcaRuntimeService
): InputAck['reason'] {
  const { id, data, stream, shell, seq, resumed } = args
  if (
    args.inputKind !== 'driving' ||
    args.requireStartupDialog !== undefined ||
    Buffer.byteLength(data) > TERMINAL_INPUT_CHUNK_MAX_BYTES
  ) {
    return 'refused'
  }
  if (runtime && isTerminalInputPaused(runtime.parts.views, id, 'desktop')) {
    return 'paused'
  }
  const owner = ptyOwnership.get(id)
  if (owner !== LOCAL_EXECUTION_HOST_ID) {
    return owner === undefined ? 'not-ready' : 'unsupported'
  }
  const provider = tryGetProviderForPty(id)
  if (!provider?.hasPty?.(id)) {
    return 'not-ready'
  }
  if (!provider.writeNumbered) {
    return 'unsupported'
  }
  const slot = holders.resolveLiveSlot(id)
  if (!slot) {
    return 'refused'
  }
  const reason = provider.writeNumbered(id, data, { stream, shell, seq, resumed }, reply)
  const last = slot.recordedInputByPty?.get(id)
  if (!reason && (last?.stream !== stream || seq > last.seq)) {
    slot.recordedInputByPty ??= new Map()
    slot.recordedInputByPty.set(id, { stream, seq })
    note(args)
    runtime?.parts.output.observeClaudeTerminalEvidence(id, {
      kind: 'input',
      data,
      fromUser: true
    })
  }
  return reason
}

export function createPtyWriteInput(deps: {
  ptyWindowHolders: PtyWindowHolderRegistry
  runtime?: OrcaRuntimeService
}): {
  writeNumbered: (args: PtyWritePayload & NumberedInput, reply: InputReply) => InputAck['reason']
  writePtyInput: (args: PtyWritePayload) => boolean | Promise<boolean>
  writePtyInputSettled: (args: PtyWritePayload) => boolean | Promise<boolean>
  writePtyInputAccepted: (args: PtyWritePayload) => boolean | Promise<boolean>
  isPtyWritePayload: (value: unknown) => value is PtyWritePayload
  isPtyViewportClaimPayload: (value: unknown) => value is PtyViewportClaimPayload
  isHoldingWindowForPty: (event: PtyIpcEvent, ptyId: string) => boolean
  isTrustedPtyWindowEvent: (event: PtyIpcEvent) => boolean
} {
  const { ptyWindowHolders, runtime } = deps

  const sendPtyWriteUnavailable = (id: string): void => {
    const slot = ptyWindowHolders.resolveLiveSlot(id)
    if (!slot || !windowHearsPty(id)) {
      return
    }
    slot.webContents.send('pty:writeUnavailable', { id })
  }

  const reportUnavailablePtyWrite = (id: string, error: unknown): void => {
    if (isPtyWriteUnavailableError(error)) {
      sendPtyWriteUnavailable(id)
    }
  }

  const writePtyProviderInputWithinLimit = (
    provider: IPtyProvider,
    args: PtyWritePayload,
    verify: Verification = false
  ): boolean | Promise<boolean> => {
    const { id, data } = args
    if (runtime && isTerminalInputPaused(runtime.parts.views, id, 'desktop')) {
      if (verify === 'numbered') {
        throw new TerminalInputPausedError()
      }
      return false
    }
    if (
      args.requireStartupDialog !== undefined &&
      !runtime?.parts.agents.claimStartupDialogChoice(id, args.requireStartupDialog)
    ) {
      return false
    }
    noteRendererPtyInput(args)
    const chunks = iterateTerminalInputChunks(data)
    const first = chunks.next()
    if (first.done) {
      return writeChunk(provider, id, data, verify)
    }
    const second = chunks.next()
    if (second.done) {
      return writeChunk(provider, id, first.value, verify)
    }
    return writePtyProviderInputChunks(provider, id, chunks, first.value, second.value, verify)
  }

  const acceptedSettlement = (id: string, settlement: WriteSettlement): boolean => {
    if (settlement.outcome === 'unverifiable') {
      // A lost acknowledgment must not trigger a fallback write of the same bytes.
      throw new Error(`PTY write acknowledgment unavailable: ${settlement.reason}`)
    }
    if (settlement.outcome === 'refused' && settlement.reason === 'endpoint_awaiting_recovery') {
      // Settlement reports what a plain write would have thrown; the pane still needs to remount.
      sendPtyWriteUnavailable(id)
    }
    return settlement.outcome === 'accepted'
  }

  const writeChunk = (
    provider: IPtyProvider,
    id: string,
    data: string,
    verify: Verification
  ): boolean | Promise<boolean> => {
    if (!verify) {
      return provider.write(id, data) !== false
    }
    const settlement = provider.writeWithSettlement(
      id,
      data,
      verify === true ? undefined : 'typing'
    )
    return isSettledWrite(settlement)
      ? acceptedSettlement(id, settlement)
      : settlement.then((settled) => acceptedSettlement(id, settled))
  }

  const failedWrite = (id: string, error: unknown, verify: Verification): false => {
    reportUnavailablePtyWrite(id, error)
    if (verify && !isPtyWriteUnavailableError(error)) {
      throw error
    }
    return false
  }

  const writePtyProviderInput = (
    provider: IPtyProvider,
    args: PtyWritePayload,
    verify: Verification = false
  ): boolean | Promise<boolean> => {
    const { id, data } = args
    try {
      const tooLarge = isTerminalInputTooLargeWithDeferredMeasurement(data)
      if (typeof tooLarge === 'boolean') {
        return tooLarge ? false : writePtyProviderInputWithinLimit(provider, args, verify)
      }
      return tooLarge
        .then((result) => {
          if (result) {
            return false
          }
          return writePtyProviderInputWithinLimit(provider, args, verify)
        })
        .catch((error) => {
          return failedWrite(id, error, verify)
        })
    } catch (error) {
      return failedWrite(id, error, verify)
    }
  }

  const writePtyProviderInputChunks = async (
    provider: IPtyProvider,
    id: string,
    chunks: Iterator<string>,
    firstChunk: string,
    secondChunk: string,
    verify: Verification
  ): Promise<boolean> => {
    try {
      let chunk: IteratorResult<string> = { done: false, value: firstChunk }
      let nextChunk: IteratorResult<string> = { done: false, value: secondChunk }
      let wroteChunk = false
      while (!chunk.done) {
        const accepted = writeChunk(provider, id, chunk.value, verify)
        if (!(typeof accepted === 'boolean' ? accepted : await accepted)) {
          if (wroteChunk) {
            // An accepted prefix is already in the PTY, so this is not a clean refusal.
            throw new Error('PTY write acknowledgment unavailable: partial_write')
          }
          return false
        }
        wroteChunk = true
        if (!nextChunk.done) {
          // Yield through the check phase for abort/data callbacks without a clamped timer tick per 16 KiB.
          await new Promise((resolve) => setImmediate(resolve))
        }
        chunk = nextChunk
        nextChunk = chunks.next()
      }
      return true
    } catch (error) {
      return failedWrite(id, error, verify)
    }
  }

  const isPtyWritePayload = (value: unknown): value is PtyWritePayload =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    (value as { id: string }).id.length > 0 &&
    typeof (value as { data?: unknown }).data === 'string' &&
    (!('requireStartupDialog' in value) ||
      value.requireStartupDialog === undefined ||
      typeof value.requireStartupDialog === 'string')

  const isPtyViewportClaimPayload = (value: unknown): value is PtyViewportClaimPayload =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    (value as { id: string }).id.length > 0 &&
    typeof (value as { cols?: unknown }).cols === 'number' &&
    Number.isFinite((value as { cols: number }).cols) &&
    typeof (value as { rows?: unknown }).rows === 'number' &&
    Number.isFinite((value as { rows: number }).rows) &&
    (value as { cols: number }).cols > 0 &&
    (value as { rows: number }).rows > 0

  const isHoldingWindowForPty = (event: PtyIpcEvent, ptyId: string): boolean =>
    ptyWindowHolders.isHoldingWindowEvent(event, ptyId)

  const isTrustedPtyWindowEvent = (event: PtyIpcEvent): boolean =>
    ptyWindowHolders.resolveSlotForSender(event.sender) !== null

  const noteRendererPtyInput = (args: PtyWritePayload): void => {
    lastInputAtByPty.set(args.id, performance.now())
    interactiveOutputCharsByPty.set(args.id, 0)
    runtime?.parts.records.terminalRunFacts.recordInput(args.id, args.inputKind, args.data)
    runtime?.parts.views.noteRemoteDesktopHostInput(args.id, args.inputKind, args.data)
  }

  const writeAndObserveInput = (
    provider: IPtyProvider,
    args: PtyWritePayload,
    verify: Verification = false
  ): boolean | Promise<boolean> => {
    const observe = (accepted: boolean): boolean => {
      if (
        accepted &&
        args.inputKind === 'driving' &&
        ptyOwnership.get(args.id) === LOCAL_EXECUTION_HOST_ID
      ) {
        runtime?.parts.output.observeClaudeTerminalEvidence(args.id, {
          kind: 'input',
          data: args.data,
          fromUser: true
        })
      }
      return accepted
    }
    const result = writePtyProviderInput(provider, args, verify)
    return typeof result === 'boolean' ? observe(result) : result.then(observe)
  }

  const writePtyInput = (args: PtyWritePayload): boolean | Promise<boolean> => {
    const provider = ptyOwnership.has(args.id) ? tryGetProviderForPty(args.id) : undefined
    if (!provider) {
      return false
    }
    try {
      return writeAndObserveInput(provider, args)
    } catch {
      return false
    }
  }

  const writePtyInputSettled = (
    args: PtyWritePayload,
    verify: Verification = 'numbered'
  ): boolean | Promise<boolean> => {
    if (!ptyOwnership.has(args.id)) {
      return false
    }
    const provider = tryGetProviderForPty(args.id)
    if (!provider?.hasPty?.(args.id)) {
      return false
    }
    return writeAndObserveInput(provider, args, verify)
  }

  const writePtyInputAccepted = (args: PtyWritePayload): boolean | Promise<boolean> => {
    if (args.requireWriteSettlement === true || args.requireWriteSettlement === 'typing') {
      const verify: Verification =
        args.requireWriteSettlement === 'typing' &&
        typeof args.seq === 'number' &&
        Number.isSafeInteger(args.seq) &&
        args.seq > 0
          ? 'numbered'
          : args.requireWriteSettlement
      return writePtyInputSettled(args, verify)
    }
    // Only local ownership can acknowledge delivery; SSH relay writes remain fire-and-forget.
    if (ptyOwnership.get(args.id) !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    const provider = tryGetProviderForPty(args.id)
    if (!provider?.hasPty?.(args.id)) {
      return false
    }
    try {
      return writeAndObserveInput(provider, args)
    } catch {
      return false
    }
  }

  const unavailable = new Map<string, NodeJS.Timeout>()
  return {
    writeNumbered(args, reply) {
      const { stream, id } = args
      try {
        const reason = forwardNumbered(args, reply, noteRendererPtyInput, ptyWindowHolders, runtime)
        if (!reason && unavailable.size) {
          clearTimeout(unavailable.get(stream))
          unavailable.delete(stream)
        }
        return reason
      } catch (error) {
        if (isPtyWriteUnavailableError(error) && !unavailable.has(stream)) {
          const expiry = setTimeout(() => unavailable.delete(stream), 30_000)
          unavailable.set(stream, expiry.unref())
          sendPtyWriteUnavailable(id)
        }
        throw error
      }
    },
    writePtyInput,
    writePtyInputSettled,
    writePtyInputAccepted,
    isPtyWritePayload,
    isPtyViewportClaimPayload,
    isHoldingWindowForPty,
    isTrustedPtyWindowEvent
  }
}
