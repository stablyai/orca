/** One Add at a time per distro: a second Add joins the first, or follows it if the user agreed to more. */
import type { WslHostAddResult } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { addOrKeepWslHost, type WslHostAddRequest } from './wsl-host-registration'

export class WslHostAdds {
  private readonly adding = new Map<
    string,
    { args: WslHostAddRequest; result: Promise<WslHostAddResult> }
  >()

  constructor(private readonly context: Parameters<typeof addOrKeepWslHost>[0]) {}

  isAdding(distro: string): boolean {
    return this.adding.has(wslDistroHolderKey(distro))
  }

  add(args: WslHostAddRequest): Promise<WslHostAddResult> {
    const key = wslDistroHolderKey(args.distro)
    const pending = this.adding.get(key)
    if (pending) {
      const agreedToMore =
        (args.setAsideLeftovers && !pending.args.setAsideLeftovers) ||
        (args.startIfStopped && !pending.args.startIfStopped)
      return agreedToMore
        ? pending.result.then(
            (result) => (result.ok ? result : this.add(args)),
            () => this.add(args)
          )
        : pending.result
    }
    const result = Promise.resolve()
      .then(() => addOrKeepWslHost(this.context, args))
      .finally(() => this.adding.delete(key))
    this.adding.set(key, { args, result })
    return result
  }
}
