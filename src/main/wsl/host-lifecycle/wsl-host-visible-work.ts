/** E9: hosts with open work across windows. Holding the set never connects anything by itself. */
import type { WslHostConnector } from './wsl-host-connector-contract'
import type { WslHostStatusBoard } from './wsl-host-status-board'

export class WslHostVisibleWork {
  private ids = new Set<string>()

  constructor(
    private readonly board: Pick<WslHostStatusBoard, 'get'>,
    private readonly connector: () => Pick<WslHostConnector, 'forgetLaunchRefusal'> | null
  ) {}

  has(environmentId: string): boolean {
    return this.ids.has(environmentId)
  }

  delete(environmentId: string): void {
    this.ids.delete(environmentId)
  }

  /**
   * Hosts being removed never count. Opening a host's work is the user's act, unlike a poll: its
   * next relaunch may try past a lasting launch refusal.
   */
  set(environmentIds: readonly string[], removing: ReadonlySet<string>): void {
    const previous = this.ids
    this.ids = new Set(environmentIds.filter((id) => !removing.has(id)))
    for (const id of this.ids) {
      const distro = previous.has(id) ? undefined : this.board.get(id)?.distro
      if (distro) {
        this.connector()?.forgetLaunchRefusal?.(distro)
      }
    }
  }
}
