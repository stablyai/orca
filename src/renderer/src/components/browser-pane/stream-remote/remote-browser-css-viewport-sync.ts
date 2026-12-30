import {
  readRemoteCssViewportSize,
  type RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'
import type {
  RemoteBrowserOperationToken,
  RemoteBrowserViewportSize
} from './stream/remote-browser-stream-tokens'

export type RemoteBrowserCssViewportSyncDeps = {
  readTarget: () => RemoteBrowserRuntimeTarget | null
  readWorktree: () => string
  readViewportSize: () => RemoteBrowserViewportSize | null
  createOperationToken: (pageId: string) => RemoteBrowserOperationToken | null
  isCurrentOperationToken: (token: RemoteBrowserOperationToken) => boolean
  evalCssViewport: (
    target: RemoteBrowserRuntimeTarget,
    worktree: string,
    pageId: string
  ) => Promise<unknown>
  setCssViewportSize: (size: RemoteBrowserViewportSize | null) => void
}

/** Generation-guarded CSS viewport reader so stale `browser.eval` replies cannot overwrite newer geometry. */
export class RemoteBrowserCssViewportSync {
  private generation = 0

  constructor(private readonly deps: RemoteBrowserCssViewportSyncDeps) {}

  invalidate(): void {
    this.generation += 1
    this.deps.setCssViewportSize(null)
  }

  async sync(pageId: string): Promise<void> {
    const target = this.deps.readTarget()
    const size = this.deps.readViewportSize()
    const operationToken = this.deps.createOperationToken(pageId)
    if (!target || !size || !operationToken) {
      return
    }
    const requestGeneration = ++this.generation
    // The stream owns fitted emulation; an unowned browser.viewport would overwrite it with a size the host cannot paint.
    try {
      // Why: the streamed bitmap can include the host compositor surface, but CDP input wants the guest page's CSS viewport coords.
      const viewport = await this.deps.evalCssViewport(target, this.deps.readWorktree(), pageId)
      if (
        requestGeneration !== this.generation ||
        !this.deps.isCurrentOperationToken(operationToken)
      ) {
        return
      }
      this.deps.setCssViewportSize(readRemoteCssViewportSize(viewport))
    } catch {
      if (
        requestGeneration !== this.generation ||
        !this.deps.isCurrentOperationToken(operationToken)
      ) {
        return
      }
      // Unknown: pointer mapping falls back to the requested and per-frame sizes.
      this.deps.setCssViewportSize(null)
    }
  }
}
