import type { RuntimeFileCommandHost } from '../file-command-host'
import type { RuntimeFileWatches } from './file-watches'

type RuntimeFileWatchHost = Pick<
  RuntimeFileCommandHost,
  'getRuntimeId' | 'requireStore' | 'resolveRuntimeFileTarget'
>

export type RuntimeFileWatchesSurface = Pick<
  RuntimeFileWatches,
  | 'readFileExplorerDir'
  | 'watchFileExplorer'
  | 'closeFileExplorerWatchersForPath'
  | 'restoreFileExplorerWatchersAfterFailedRemoval'
  | 'forgetFileExplorerWatchersAfterRemoval'
>

export class LazyRuntimeFileWatches implements RuntimeFileWatchesSurface {
  private instance: RuntimeFileWatches | null = null
  private instancePromise: Promise<RuntimeFileWatches> | null = null

  constructor(private readonly host: RuntimeFileWatchHost) {}

  private load(): Promise<RuntimeFileWatches> {
    if (this.instance) {
      return Promise.resolve(this.instance)
    }
    return (this.instancePromise ??= import('./file-watches')
      .then(({ RuntimeFileWatches: Ctor }) => {
        const created = new Ctor(this.host)
        this.instance = created
        return created
      })
      .catch((error: unknown) => {
        // A transient import failure must not pin every later call to the same rejection.
        this.instancePromise = null
        throw error
      }))
  }

  readFileExplorerDir: RuntimeFileWatchesSurface['readFileExplorerDir'] = async (...args) =>
    (await this.load()).readFileExplorerDir(...args)

  watchFileExplorer: RuntimeFileWatchesSurface['watchFileExplorer'] = async (...args) =>
    (await this.load()).watchFileExplorer(...args)

  closeFileExplorerWatchersForPath: RuntimeFileWatchesSurface['closeFileExplorerWatchersForPath'] =
    async (...args) => {
      const pending = this.instancePromise
      if (!pending) {
        return
      }
      const watches = await pending.catch(() => null)
      await watches?.closeFileExplorerWatchersForPath(...args)
    }

  restoreFileExplorerWatchersAfterFailedRemoval: RuntimeFileWatchesSurface['restoreFileExplorerWatchersAfterFailedRemoval'] =
    async (...args) => {
      const pending = this.instancePromise
      if (!pending) {
        return
      }
      const watches = await pending.catch(() => null)
      await watches?.restoreFileExplorerWatchersAfterFailedRemoval(...args)
    }

  forgetFileExplorerWatchersAfterRemoval: RuntimeFileWatchesSurface['forgetFileExplorerWatchersAfterRemoval'] =
    (...args) => {
      if (this.instance) {
        this.instance.forgetFileExplorerWatchersAfterRemoval(...args)
        return
      }
      if (this.instancePromise) {
        void this.instancePromise
          .then((watches) => watches.forgetFileExplorerWatchersAfterRemoval(...args))
          .catch(() => undefined)
      }
    }
}
