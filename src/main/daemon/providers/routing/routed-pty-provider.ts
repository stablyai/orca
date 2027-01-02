import type {
  IPtyProvider,
  PtyProviderBufferSnapshot,
  PtyProviderBufferSnapshotOptions
} from '../../../providers/pty/provider-contract'
import type { SavedKittyImage } from '../../emulation/kitty-image-screens'
import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import type { WriteSettlement } from '#shared/terminal/pty/lifecycle/pty-write-settlement'

/** Forwards each per-terminal call to the provider that owns the terminal. */
export abstract class RoutedPtyProvider implements Partial<IPtyProvider> {
  protected abstract providerFor(id: string): IPtyProvider

  getPtyAvailability(id: string): boolean | null {
    return this.providerFor(id).getPtyAvailability?.(id) ?? null
  }

  write(id: string, data: string): boolean | void {
    return this.providerFor(id).write(id, data)
  }

  supportsNumberedInput(id: string): boolean {
    return this.providerFor(id).supportsNumberedInput?.(id) === true
  }

  writeNumbered: NonNullable<IPtyProvider['writeNumbered']> = (id, data, frame, reply) => {
    const provider = this.providerFor(id)
    return provider.writeNumbered ? provider.writeNumbered(id, data, frame, reply) : 'unsupported'
  }

  async writeWithSettlement(id: string, data: string, policy?: 'typing'): Promise<WriteSettlement> {
    return await this.providerFor(id).writeWithSettlement(id, data, policy)
  }

  resize(id: string, cols: number, rows: number, cell?: PtyCellSize): void {
    this.providerFor(id).resize(id, cols, rows, cell)
  }

  pauseProducer(id: string): void {
    this.providerFor(id).pauseProducer?.(id)
  }

  resumeProducer(id: string): void {
    this.providerFor(id).resumeProducer?.(id)
  }

  setPtyBackgrounded(id: string, background: boolean): void {
    this.providerFor(id).setPtyBackgrounded?.(id, background)
  }

  setLaunchNote: NonNullable<IPtyProvider['setLaunchNote']> = (id, change) =>
    this.providerFor(id).setLaunchNote?.(id, change)

  async sendSignal(id: string, signal: string): Promise<void> {
    await this.providerFor(id).sendSignal(id, signal)
  }

  async getCwd(id: string): Promise<string> {
    return this.providerFor(id).getCwd(id)
  }

  async getInitialCwd(id: string): Promise<string> {
    return this.providerFor(id).getInitialCwd(id)
  }

  async getAppliedSize(id: string): Promise<{ cols: number; rows: number } | null> {
    return (await this.providerFor(id).getAppliedSize?.(id)) ?? null
  }

  async getBufferSnapshot(
    id: string,
    opts?: PtyProviderBufferSnapshotOptions
  ): Promise<PtyProviderBufferSnapshot | null> {
    return (await this.providerFor(id).getBufferSnapshot?.(id, opts)) ?? null
  }

  async getImages(id: string, paintedSeq?: number): Promise<SavedKittyImage[]> {
    return (await this.providerFor(id).getImages?.(id, paintedSeq)) ?? []
  }

  supportsVisibleProjectionSnapshot(id: string): boolean {
    return this.providerFor(id).supportsVisibleProjectionSnapshot?.(id) === true
  }

  async clearBuffer(id: string): Promise<void> {
    await this.providerFor(id).clearBuffer(id)
  }

  async resetInputModes(id: string): Promise<void> {
    await this.providerFor(id).resetInputModes(id)
  }

  async reportFocusLost(id: string): Promise<void> {
    await this.providerFor(id).reportFocusLost?.(id)
  }

  // Stays synchronous: undefined means the terminal is ready for input now.
  prepareInput(id: string): Promise<void> | void {
    return this.providerFor(id).prepareInput?.(id)
  }

  async requestRepaint(id: string): Promise<void> {
    await this.providerFor(id).requestRepaint?.(id)
  }

  async closeStartupQueryAuthority(id: string): Promise<number> {
    return (await this.providerFor(id).closeStartupQueryAuthority?.(id)) ?? 0
  }

  acknowledgeDataEvent(id: string, charCount: number): void {
    this.providerFor(id).acknowledgeDataEvent(id, charCount)
  }

  async hasChildProcesses(id: string): Promise<boolean> {
    return this.providerFor(id).hasChildProcesses(id)
  }

  async getForegroundProcess(id: string): Promise<string | null> {
    return this.providerFor(id).getForegroundProcess(id)
  }

  async confirmForegroundProcess(id: string): Promise<string | null> {
    return this.providerFor(id).confirmForegroundProcess?.(id) ?? null
  }

  async confirmShellForeground(id: string): Promise<boolean> {
    return (await this.providerFor(id).confirmShellForeground?.(id)) ?? false
  }

  async confirmMouseTrackingStale(id: string): Promise<boolean> {
    return (await this.providerFor(id).confirmMouseTrackingStale?.(id)) ?? false
  }
}
