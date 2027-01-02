import type { RuntimeTerminalDriverState } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'

type RuntimeTerminalDriverDependencies = {
  notifyChanged: (ptyId: string, next: RuntimeTerminalDriverState) => void
  canClaimMobileFloor: (ptyId: string, clientId: string) => boolean
  commitMobileFloor: (
    ptyId: string,
    clientId: string,
    previousFloor: RuntimeTerminalDriverState,
    isCurrent: () => boolean
  ) => Promise<void>
}

type MobileInputFloorState = {
  base: RuntimeTerminalDriverState
  generation: number
  committedGeneration: number
  pending: Map<symbol, { clientId: string; generation: number }>
}

// One value, so a write that began on an idle terminal can tell it is still idle.
const IDLE: RuntimeTerminalDriverState = { kind: 'idle' }

export class RuntimeTerminalDriverController {
  private readonly current = new Map<string, RuntimeTerminalDriverState>()
  private readonly listeners = new Map<string, Set<(driver: RuntimeTerminalDriverState) => void>>()
  private readonly inputFloorClaims = new Map<string, MobileInputFloorState>()
  private readonly desktopReclaims = new Map<string, symbol>()

  constructor(private readonly deps: RuntimeTerminalDriverDependencies) {}

  get(ptyId: string): RuntimeTerminalDriverState {
    return this.current.get(ptyId) ?? IDLE
  }

  getAll(): Map<string, RuntimeTerminalDriverState> {
    return new Map(this.current)
  }

  set(ptyId: string, next: RuntimeTerminalDriverState): void {
    // A desktop reclaim or disconnect supersedes unfinished mobile input.
    if (next.kind !== 'mobile') {
      this.inputFloorClaims.delete(ptyId)
    }
    const prev = this.get(ptyId)
    if (prev.kind === next.kind) {
      if (prev.kind === 'mobile' && next.kind === 'mobile' && prev.clientId === next.clientId) {
        return
      }
      if (prev.kind !== 'mobile' && next.kind !== 'mobile') {
        return
      }
    }
    if (next.kind === 'idle') {
      this.current.delete(ptyId)
    } else {
      this.current.set(ptyId, next)
    }
    this.deps.notifyChanged(ptyId, next)
    const listeners = this.listeners.get(ptyId)
    if (listeners) {
      notifyRuntimeListeners(listeners, (listener) => listener(next), 'pty-driver')
    }
  }

  clear(ptyId: string): boolean {
    this.inputFloorClaims.delete(ptyId)
    this.desktopReclaims.delete(ptyId)
    if (!this.current.delete(ptyId)) {
      return false
    }
    this.deps.notifyChanged(ptyId, { kind: 'idle' })
    return true
  }

  cancelDesktopReclaim(ptyId: string): void {
    this.desktopReclaims.delete(ptyId)
  }

  beginDesktopReclaim(ptyId: string): { isCurrent: () => boolean; finish: () => void } {
    const token = Symbol('desktop-reclaim')
    this.desktopReclaims.set(ptyId, token)
    return {
      isCurrent: () => this.desktopReclaims.get(ptyId) === token,
      finish: () => {
        if (this.desktopReclaims.get(ptyId) === token) {
          this.desktopReclaims.delete(ptyId)
        }
      }
    }
  }

  subscribe(ptyId: string, listener: (driver: RuntimeTerminalDriverState) => void): () => void {
    const listeners =
      this.listeners.get(ptyId) ?? new Set<(driver: RuntimeTerminalDriverState) => void>()
    listeners.add(listener)
    this.listeners.set(ptyId, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        this.listeners.delete(ptyId)
      }
    }
  }

  beginMobileInputFloor(
    ptyId: string,
    clientId: string
  ): { commit: () => Promise<void>; rollback: () => void } | null {
    if (!this.deps.canClaimMobileFloor(ptyId, clientId)) {
      return null
    }
    const state = this.inputFloorClaims.get(ptyId) ?? {
      base: this.get(ptyId),
      generation: 0,
      committedGeneration: 0,
      pending: new Map<symbol, { clientId: string; generation: number }>()
    }
    this.inputFloorClaims.set(ptyId, state)
    const token = Symbol('mobile-input-floor')
    const generation = ++state.generation
    state.pending.set(token, { clientId, generation })
    this.set(ptyId, { kind: 'mobile', clientId })
    let settled = false
    return {
      commit: async () => {
        if (settled) {
          return
        }
        settled = true
        state.pending.delete(token)
        if (this.inputFloorClaims.get(ptyId) !== state || generation < state.committedGeneration) {
          this.deleteSettledClaim(ptyId, state)
          return
        }
        const previousFloor = state.base
        state.committedGeneration = generation
        state.base = { kind: 'mobile', clientId }
        this.desktopReclaims.delete(ptyId)
        await this.deps.commitMobileFloor(
          ptyId,
          clientId,
          previousFloor,
          () =>
            this.inputFloorClaims.get(ptyId) === state && state.committedGeneration === generation
        )
        this.deleteSettledClaim(ptyId, state)
      },
      rollback: () => {
        if (settled) {
          return
        }
        settled = true
        state.pending.delete(token)
        if (this.inputFloorClaims.get(ptyId) !== state) {
          return
        }
        const current = this.get(ptyId)
        if (current.kind === 'mobile' && current.clientId === clientId) {
          const pendingClientId = Array.from(state.pending.values()).at(-1)?.clientId
          this.set(
            ptyId,
            pendingClientId ? { kind: 'mobile', clientId: pendingClientId } : state.base
          )
        }
        this.deleteSettledClaim(ptyId, state)
      }
    }
  }

  private deleteSettledClaim(ptyId: string, state: MobileInputFloorState): void {
    if (state.pending.size === 0 && this.inputFloorClaims.get(ptyId) === state) {
      this.inputFloorClaims.delete(ptyId)
    }
  }
}
