import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type { RemoteRuntimeInputEndpoint } from '../input/remote-runtime-recovery-input-hold'

type Bound = { readonly handle: string; readonly ptyId: string }

/** Which host terminal the pane shows, and how far along that is. It calls nobody, so nothing can change halfway through a verb. */
export class BoundTerminal {
  private boundHandle: string | null = null
  private boundPtyId: string | null = null
  private boundIncarnationId: string | null = null
  private createdHandle: string | null = null
  private isConnected = false
  private isConnecting = false
  private isEnded = false
  private isDestroyed = false

  constructor(private readonly environmentId: string) {}

  get handle(): string | null {
    return this.boundHandle
  }

  get ptyId(): string | null {
    return this.boundPtyId
  }

  get incarnationId(): string | null {
    return this.boundIncarnationId
  }

  get connected(): boolean {
    return this.isConnected
  }

  get connecting(): boolean {
    return this.isConnecting
  }

  get ended(): boolean {
    return this.isEnded
  }

  get destroyed(): boolean {
    return this.isDestroyed
  }

  isConnectedTo(handle: string, ptyId: string | null): boolean {
    return (
      !this.isDestroyed &&
      this.isConnected &&
      this.boundHandle === handle &&
      this.boundPtyId === ptyId &&
      ptyId !== null
    )
  }

  /** A terminal this pane created has no history, so an empty first image there is not a gap. */
  isCreatedHere(handle: string | null): boolean {
    return this.createdHandle === handle
  }

  /** Where input typed at `handle` belongs, by what is known of its process now. */
  endpoint(handle: string): RemoteRuntimeInputEndpoint {
    return { handle, incarnationId: this.boundIncarnationId }
  }

  startOpening(): void {
    this.isEnded = false
    this.isConnecting = true
  }

  /** Looks for the terminal again; unlike a new open, it does not revive an ended pane. */
  resumeOpening(): void {
    this.isConnecting = true
  }

  stopOpening(): void {
    this.isConnecting = false
  }

  bind(handle: string): asserts this is Bound {
    this.nameHandle(handle)
    this.bindPty()
  }

  /** Alone only while an open is under way: the pty id follows, or was dropped before. */
  nameHandle(handle: string | null): void {
    this.boundHandle = handle
  }

  /** The second half of `bind`, for an open that tells the pane in between. */
  bindPty(): asserts this is Bound {
    // Why `!`: only a pane closed from inside that call has no handle, and the id then fits no terminal.
    this.boundPtyId = toRemoteRuntimePtyId(this.boundHandle!, this.environmentId)
  }

  namePty(ptyId: string | null): void {
    this.boundPtyId = ptyId
  }

  learnIncarnation(incarnationId: string | null): void {
    this.boundIncarnationId = incarnationId
  }

  noteCreated(): void {
    this.createdHandle = this.boundHandle
  }

  goLive(): void {
    this.isConnected = true
  }

  goOffline(): void {
    this.isConnected = false
  }

  end(): void {
    this.isConnected = false
    this.isConnecting = false
    this.isEnded = true
  }

  forget(): void {
    this.boundHandle = null
    this.boundPtyId = null
  }

  destroy(): void {
    this.isDestroyed = true
  }
}
