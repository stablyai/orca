import type { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import type { HeadlessTerminalRow } from '../../../daemon/emulation/headless-terminal-rows'
import { SessionEmulatorSlot } from '../../../daemon/sessions/session-emulator-slot'
import {
  readSuspendedPreviewCursorContext,
  readSuspendedPreviewTailRows,
  readSuspendedPreviewVisibleRows
} from '../../../daemon/sessions/suspended-emulator-preview'
import type { TerminalViewAttributes } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalGridReadOptions } from '../../../../shared/terminal/viewport/terminal-line-applied-columns'

export type RuntimeHeadlessEmulator = HeadlessEmulator & { idleSlot?: SessionEmulatorSlot }

export async function resizeHeadlessEmulator(
  emulator: RuntimeHeadlessEmulator,
  cols: number,
  rows: number
): Promise<void> {
  const slot = emulator.idleSlot
  const checkpoint = slot?.peekSuspendedCheckpoint()
  if (slot && checkpoint) {
    if (checkpoint.cols === cols && checkpoint.rows === rows) {
      return
    }
    if (!(await slot.wake())) {
      return
    }
  }
  emulator.resize(cols, rows)
}

export async function clearHeadlessScrollback(emulator: RuntimeHeadlessEmulator): Promise<void> {
  const slot = emulator.idleSlot
  if (!slot || (await slot.wake())) {
    emulator.clearScrollback()
  }
}

export type IdleSuspendableHeadlessEmulatorOptions = {
  initialEmulator: HeadlessEmulator
  initialDims: { cols: number; rows: number }
  recreateOptions: ConstructorParameters<typeof SessionEmulatorSlot>[0]['recreateOptions']
  canSuspend: (slot: SessionEmulatorSlot) => boolean
  getGeneration: () => number
  onConptyDa1OverrideInstalled: () => void
  onQueryReplyForwardingDisabled: () => void
}

function bottomLinesFromRows(
  rows: readonly HeadlessTerminalRow[],
  maxNonBlank: number,
  maxRows: number
): string[] {
  const lowest = Math.max(0, rows.length - maxRows)
  const lines: string[] = []
  let nonBlank = 0
  for (let row = rows.length - 1; row >= lowest && nonBlank < maxNonBlank; row -= 1) {
    const text = rows[row]?.text ?? ''
    nonBlank += text.trim().length > 0 ? 1 : 0
    lines.push(text)
  }
  return lines.toReversed()
}

/**
 * Wraps a main-owned HeadlessEmulator in a SessionEmulatorSlot so idle SSH / fallback terminals
 * compress to an LZ4 checkpoint after 60s and transparently rehydrate on demand.
 */
export function createIdleSuspendableHeadlessEmulator(
  options: IdleSuspendableHeadlessEmulatorOptions
): RuntimeHeadlessEmulator {
  // Destructure before constructing closures so initialEmulator is never pinned past suspension.
  const {
    initialEmulator,
    initialDims,
    recreateOptions,
    canSuspend,
    getGeneration,
    onConptyDa1OverrideInstalled,
    onQueryReplyForwardingDisabled
  } = options
  let lastKnownSize = { cols: initialDims.cols, rows: initialDims.rows }
  let detached = false
  let lastLiveGeneration = 0
  const slot = new SessionEmulatorSlot({
    emulator: initialEmulator,
    recreateOptions,
    canSuspend: () => canSuspend(slot),
    incrementalSuspend: {
      getGeneration: () => {
        // Exit holds must drain the old PTY's chain independently of a reused id.
        if (!detached) {
          lastLiveGeneration = getGeneration()
        }
        return lastLiveGeneration
      }
    }
  })
  const facade: Partial<RuntimeHeadlessEmulator> = {
    idleSlot: slot,
    dispose: () => {
      slot.dispose()
    },
    disableQueryReplyForwarding: () => {
      detached = true
      onQueryReplyForwardingDisabled()
      slot.cancelTimer()
      slot.peekResident()?.disableQueryReplyForwarding()
    },
    installConptyPrimaryDeviceAttributesOverride: () => {
      onConptyDa1OverrideInstalled()
      slot.peekResident()?.installConptyPrimaryDeviceAttributesOverride()
    },
    applyPushedViewAttributes: (attributes: TerminalViewAttributes) => {
      // Suspended terminals apply current view attributes upon rehydration without waking idle checkpoints.
      const resident = slot.peekResident()
      if (!resident) {
        return
      }
      const hadColorOverrides = resident.colorState !== undefined
      resident.applyPushedViewAttributes(attributes)
      if (hadColorOverrides && resident.colorState === undefined) {
        slot.notePreconditionChanged()
      }
    },
    get colorState() {
      return slot.peekResident()?.colorState
    },
    get isAlternateScreen() {
      return slot.peekAlternateScreen() ?? false
    },
    get isSynchronizedOutput() {
      return slot.peekResident()?.isSynchronizedOutput ?? false
    },
    get partialEscapeTailAnsi() {
      return slot.getPartialEscapeTailAnsi()
    },
    getAppliedSize: () => slot.getAppliedSize() ?? lastKnownSize,
    getCwd: () => slot.getCwd(),
    isCursorOnEmptyPromptLine: () => slot.isCursorOnEmptyPromptLine(),
    getSnapshotMetadata: () => {
      const checkpoint = slot.peekSuspendedCheckpoint()
      if (checkpoint) {
        const { cols, rows, modes, cwd, lastTitle } = checkpoint.visibleProjection
        return { cols, rows, modes: structuredClone(modes), cwd, lastTitle }
      }
      const resident = slot.ensureResidentReadOnly()
      if (!resident) {
        throw new Error('Emulator has been disposed')
      }
      return resident.getSnapshotMetadata()
    },
    getVisibleRows: (opts?: TerminalGridReadOptions) => {
      const preview = slot.peekSuspendedCheckpoint()?.preview
      if (preview) {
        return readSuspendedPreviewVisibleRows(preview, opts)
      }
      return slot.ensureResidentReadOnly()?.getVisibleRows(opts) ?? []
    },
    getVisibleLines: () => {
      const preview = slot.peekSuspendedCheckpoint()?.preview
      if (preview) {
        return preview.visibleRows.map((row) => row.text)
      }
      return slot.ensureResidentReadOnly()?.getVisibleLines() ?? []
    },
    getBottomVisibleLines: (maxNonBlank: number, maxRows: number) => {
      const preview = slot.peekSuspendedCheckpoint()?.preview
      if (preview) {
        const rows = preview.clippedVisibleRows ?? preview.visibleRows
        return bottomLinesFromRows(rows, maxNonBlank, maxRows)
      }
      return slot.ensureResidentReadOnly()?.getBottomVisibleLines(maxNonBlank, maxRows) ?? []
    },
    getVisibleBufferRange: () => {
      const preview = slot.peekSuspendedCheckpoint()?.preview
      if (preview) {
        return { ...preview.visibleRange }
      }
      return (
        slot.ensureResidentReadOnly()?.getVisibleBufferRange() ?? {
          start: 0,
          endExclusive: 0,
          totalLength: 0
        }
      )
    },
    getCursorLineContext: (rowsAbove?: number, opts?: TerminalGridReadOptions) => {
      const checkpoint = slot.peekSuspendedCheckpoint()
      if (checkpoint?.preview) {
        return readSuspendedPreviewCursorContext(
          checkpoint.preview,
          checkpoint.rows,
          rowsAbove,
          opts
        )
      }
      return slot.ensureResidentReadOnly()?.getCursorLineContext(rowsAbove, opts) ?? null
    },
    getBufferTailRows: (limit: number) => {
      const preview = slot.peekSuspendedCheckpoint()?.preview
      if (preview) {
        const rows = readSuspendedPreviewTailRows(preview, limit)
        if (rows !== null) {
          return rows
        }
      }
      return slot.ensureResidentReadOnly()?.getBufferTailRows(limit) ?? []
    },
    getBufferTailLines: (limit: number) => {
      const preview = slot.peekSuspendedCheckpoint()?.preview
      if (preview) {
        const rows = readSuspendedPreviewTailRows(preview, limit)
        if (rows !== null) {
          return rows.map((row) => row.text)
        }
      }
      return slot.ensureResidentReadOnly()?.getBufferTailLines(limit) ?? []
    },
    getSnapshot: (opts?: { scrollbackRows?: number }) => {
      const snapshot = slot.getSnapshot(opts)
      if (!snapshot) {
        throw new Error('Emulator has been disposed')
      }
      return snapshot
    },
    resize: (cols: number, rows: number) => {
      lastKnownSize = { cols, rows }
      slot.resize(cols, rows)
    },
    clearScrollback: () => {
      slot.clearScrollback()
    },
    write: slot.write,
    writeFireAndForget: slot.writeFireAndForget,
    setCwd: (cwd: string | null) => {
      slot.activateResident()?.setCwd(cwd)
    },
    setLastTitle: (title: string) => {
      slot.activateResident()?.setLastTitle(title)
    },
    setRestoredOscLinks: (links: TerminalOscLinkRange[] | undefined) => {
      slot.activateResident()?.setRestoredOscLinks(links)
    },
    applyKittyKeyboardFlags: (flags: number) =>
      Number.isInteger(flags) && flags > 0 ? slot.write(`\x1b[=${flags};1u`) : Promise.resolve()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates all remaining HeadlessEmulator members to the active resident instance.
  return new Proxy(facade as RuntimeHeadlessEmulator, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) {
        return Reflect.get(target, prop, receiver)
      }
      const resident = slot.activateResident()
      if (!resident) {
        return undefined
      }
      const value: unknown = Reflect.get(resident, prop, resident)
      return typeof value === 'function' ? value.bind(resident) : value
    }
  })
}
