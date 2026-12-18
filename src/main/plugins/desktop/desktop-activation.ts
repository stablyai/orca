import { randomUUID } from 'node:crypto'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

/** One local command can pick once, then open one panel. Never attach authority to invokeCommand IPC. */
export class DesktopActivation {
  readonly token = randomUUID()
  readonly controller = new AbortController()
  private phase: 'ready' | 'picking' | 'picked' | 'spent' = 'ready'
  private expires = Date.now() + 8000

  constructor(
    readonly key: string,
    readonly revision: string,
    readonly focusId: string
  ) {}

  consume(key: string, token: string, action: 'pick' | 'panel'): void {
    const allowed = this.phase === 'ready' || (action === 'panel' && this.phase === 'picked')
    if (
      !allowed ||
      this.key !== key ||
      this.token !== token ||
      this.controller.signal.aborted ||
      Date.now() > this.expires
    ) {
      throw new PluginHostCallError(
        'not_permitted',
        'Run the command from its Desktop menu or system shortcut'
      )
    }
    this.phase = action === 'pick' ? 'picking' : 'spent'
  }

  releasePick(): void {
    if (this.phase !== 'picking' || this.controller.signal.aborted) {
      throw new PluginHostCallError('cancelled', 'Desktop selection cancelled')
    }
    this.phase = 'picked'
    this.expires = Date.now() + 3000
  }

  cancel(): void {
    this.phase = 'spent'
    this.controller.abort()
  }
}
