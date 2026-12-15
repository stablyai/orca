import type {
  HeadlessEmulator,
  HeadlessEmulatorWriteOptions
} from '../../../daemon/emulation/headless-emulator'
import type { HeadlessTerminalRow } from '../../../daemon/emulation/headless-terminal-rows'
import { SessionEmulatorSlot } from '../../../daemon/sessions/session-emulator-slot'
import { tryReadSuspendedVisibleRows } from '../../../daemon/sessions/suspended-emulator-checkpoint'
import type { TerminalViewAttributes } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalGridReadOptions } from '../../../../shared/terminal/viewport/terminal-line-applied-columns'

export type IdleSuspendableHeadlessEmulatorOptions = {
  initialEmulator: HeadlessEmulator
  initialDims: { cols: number; rows: number }
  recreateOptions: ConstructorParameters<typeof SessionEmulatorSlot>[0]['recreateOptions']
  canSuspend: (slot: SessionEmulatorSlot) => boolean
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
): HeadlessEmulator {
  // Destructure before constructing closures so initialEmulator is never pinned past suspension.
  const {
    initialEmulator,
    initialDims,
    recreateOptions,
    canSuspend,
    onConptyDa1OverrideInstalled,
    onQueryReplyForwardingDisabled
  } = options
  let lastKnownSize = { cols: initialDims.cols, rows: initialDims.rows }
  const slot = new SessionEmulatorSlot({
    emulator: initialEmulator,
    recreateOptions,
    canSuspend: () => canSuspend(slot)
  })
  const facade: Partial<HeadlessEmulator> = {
    dispose: () => {
      slot.dispose()
    },
    disableQueryReplyForwarding: () => {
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
    getSnapshotMetadata: () => {
      const checkpoint = slot.peekSuspendedCheckpoint()
      if (checkpoint) {
        const { cols, rows, modes, cwd, lastTitle } = checkpoint.visibleProjection
        return { cols, rows, modes: structuredClone(modes), cwd, lastTitle }
      }
      const resident = slot.activateResident()
      if (!resident) {
        throw new Error('Emulator has been disposed')
      }
      return resident.getSnapshotMetadata()
    },
    getVisibleRows: (opts?: TerminalGridReadOptions) => {
      const checkpoint = slot.peekSuspendedCheckpoint()
      if (checkpoint) {
        const rows = tryReadSuspendedVisibleRows(checkpoint, opts)
        if (rows) {
          return rows
        }
      }
      return slot.activateResident()?.getVisibleRows(opts) ?? []
    },
    getVisibleLines: () => {
      const checkpoint = slot.peekSuspendedCheckpoint()
      if (checkpoint) {
        const rows = tryReadSuspendedVisibleRows(checkpoint)
        if (rows) {
          return rows.map((row) => row.text)
        }
      }
      return slot.activateResident()?.getVisibleLines() ?? []
    },
    getBottomVisibleLines: (maxNonBlank: number, maxRows: number) => {
      const checkpoint = slot.peekSuspendedCheckpoint()
      if (checkpoint) {
        const rows = tryReadSuspendedVisibleRows(checkpoint, { clipToGrid: true })
        if (rows) {
          return bottomLinesFromRows(rows, maxNonBlank, maxRows)
        }
      }
      return slot.activateResident()?.getBottomVisibleLines(maxNonBlank, maxRows) ?? []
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
    write: (data: string, opts?: HeadlessEmulatorWriteOptions) => {
      const resident = slot.activateResident()
      return resident ? resident.write(data, opts) : Promise.resolve()
    },
    writeFireAndForget: (data: string) => {
      slot.writeFireAndForget(data)
    },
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
      slot.activateResident()?.applyKittyKeyboardFlags(flags) ?? Promise.resolve()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates all remaining HeadlessEmulator members to the active resident instance.
  return new Proxy(facade as HeadlessEmulator, {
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
