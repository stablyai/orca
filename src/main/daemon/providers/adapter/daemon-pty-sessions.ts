import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { WslPaneBootIdentity } from '../wsl/daemon-wsl-pane-boot-identity'
import { DaemonPtyInputClosedIncarnations } from './daemon-pty-input-closed-incarnations'
import { DaemonPtyInventoryObservation } from './daemon-pty-inventory-observation'

/** The sessions this adapter holds, and what it knows about each one. */
export class DaemonPtySessions {
  readonly active = new Set<string>()
  readonly incarnations = new Map<string, string>()
  readonly inventory = new DaemonPtyInventoryObservation(this.active, this.incarnations)
  readonly inputClosed = new DaemonPtyInputClosedIncarnations()
  readonly initialCwds = new Map<string, string>()
  readonly wslDistros = new Map<string, string>()
  /** ORCA_PANE_KEY a WSL session was spawned with; its shell's folder is read by it at Sleep. */
  readonly wslPaneKeys = new Map<string, string>()
  /** Bridge sessions this adapter turned into host loss; only their later close may find them gone. */
  readonly hostLost = new Set<string>()
  /** Exits not reported yet: their host is still being asked whether it is going away. */
  readonly undecidedExits = new Map<string, Omit<DaemonPtyRouterExitEvent, 'id'>>()

  constructor(readonly wslBootIdentity: WslPaneBootIdentity) {}

  isInputClosed(id: string): boolean {
    return this.inputClosed.isClosed(id, this.inventory.currentIncarnation(id))
  }

  noteSpawnReply(
    sessionId: string,
    reply: { isNew: boolean; incarnationId?: string; inputClosed?: true }
  ): void {
    if (reply.incarnationId) {
      this.incarnations.set(sessionId, reply.incarnationId)
    }
    this.inputClosed.sync(sessionId, reply)
    this.hostLost.delete(sessionId)
    // Its predecessor's: this terminal's own exit would have ended the spawn before here.
    this.undecidedExits.delete(sessionId)
  }

  /** Records a spawn result's WSL distro (and its boot id), or clears it when `clear`. */
  noteWslDistro(
    sessionId: string,
    wslDistro: string | undefined,
    clear: boolean,
    incarnationId?: string
  ): void {
    if (wslDistro) {
      this.wslDistros.set(sessionId, wslDistro)
      this.wslBootIdentity.noteSpawn(sessionId, wslDistro, incarnationId)
    } else if (clear) {
      this.wslDistros.delete(sessionId)
      this.wslBootIdentity.forget(sessionId)
    }
  }
}
