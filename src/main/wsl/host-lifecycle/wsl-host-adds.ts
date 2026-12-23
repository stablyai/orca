/** One Add at a time per distro: a second Add of the same distro joins the first. */
import type { WslHostAddResult } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { addOrKeepWslHost } from './wsl-host-registration'

export class WslHostAdds {
  private readonly adding = new Map<string, Promise<WslHostAddResult>>()

  constructor(private readonly context: Parameters<typeof addOrKeepWslHost>[0]) {}

  isAdding(distro: string): boolean {
    return this.adding.has(wslDistroHolderKey(distro))
  }

  add(args: { distro: string; startIfStopped?: boolean }): Promise<WslHostAddResult> {
    const key = wslDistroHolderKey(args.distro)
    const pending = this.adding.get(key)
    if (pending) {
      return pending
    }
    const operation = Promise.resolve()
      .then(() => addOrKeepWslHost(this.context, args))
      .finally(() => {
        if (this.adding.get(key) === operation) {
          this.adding.delete(key)
        }
      })
    this.adding.set(key, operation)
    return operation
  }
}
