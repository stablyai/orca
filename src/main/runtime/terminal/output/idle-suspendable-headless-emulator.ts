import type {
  HeadlessEmulator,
  HeadlessEmulatorWriteOptions
} from '../../../daemon/emulation/headless-emulator'
import { SessionEmulatorSlot } from '../../../daemon/sessions/session-emulator-slot'
import type { TerminalViewAttributes } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'

export type IdleSuspendableHeadlessEmulatorOptions = {
  initialEmulator: HeadlessEmulator
  initialDims: { cols: number; rows: number }
  recreateOptions: ConstructorParameters<typeof SessionEmulatorSlot>[0]['recreateOptions']
  canSuspend: (slot: SessionEmulatorSlot) => boolean
  onConptyDa1OverrideInstalled: () => void
  onQueryReplyForwardingDisabled: () => void
}

/**
 * Wraps a main-owned HeadlessEmulator in a SessionEmulatorSlot so idle SSH / fallback terminals
 * compress to an LZ4 checkpoint after 60s and transparently rehydrate on demand.
 */
export function createIdleSuspendableHeadlessEmulator(
  options: IdleSuspendableHeadlessEmulatorOptions
): HeadlessEmulator {
  let lastKnownSize = { cols: options.initialDims.cols, rows: options.initialDims.rows }
  const slot = new SessionEmulatorSlot({
    emulator: options.initialEmulator,
    recreateOptions: options.recreateOptions,
    canSuspend: () => options.canSuspend(slot)
  })
  const facade: Partial<HeadlessEmulator> = {
    dispose: () => {
      slot.dispose()
    },
    disableQueryReplyForwarding: () => {
      options.onQueryReplyForwardingDisabled()
      slot.cancelTimer()
      slot.peekResident()?.disableQueryReplyForwarding()
    },
    installConptyPrimaryDeviceAttributesOverride: () => {
      options.onConptyDa1OverrideInstalled()
      slot.peekResident()?.installConptyPrimaryDeviceAttributesOverride()
    },
    applyPushedViewAttributes: (attributes: TerminalViewAttributes) => {
      // Suspended terminals apply current view attributes upon rehydration without waking idle checkpoints.
      slot.peekResident()?.applyPushedViewAttributes(attributes)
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
