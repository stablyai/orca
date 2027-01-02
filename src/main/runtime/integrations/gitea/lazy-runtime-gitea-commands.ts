import type { RuntimeGiteaCommands, RuntimeGiteaCommandsDeps } from './runtime-gitea-commands'

type GiteaSurface = Pick<RuntimeGiteaCommands, Exclude<keyof RuntimeGiteaCommands, 'constructor'>>

/** Keeps the Gitea client and its zod-free path out of startup; the first phone read loads it. */
export class LazyRuntimeGiteaCommands implements GiteaSurface {
  private instancePromise: Promise<RuntimeGiteaCommands> | null = null

  constructor(private readonly deps: RuntimeGiteaCommandsDeps) {}

  private load(): Promise<RuntimeGiteaCommands> {
    return (this.instancePromise ??= import('./runtime-gitea-commands')
      .then(({ RuntimeGiteaCommands: Ctor }) => new Ctor(this.deps))
      .catch((error: unknown) => {
        // A transient import failure must not pin every later call to the same rejection.
        this.instancePromise = null
        throw error
      }))
  }

  listGiteaRepoPRs: GiteaSurface['listGiteaRepoPRs'] = async (...args) =>
    (await this.load()).listGiteaRepoPRs(...args)

  getGiteaRepoPRDetails: GiteaSurface['getGiteaRepoPRDetails'] = async (...args) =>
    (await this.load()).getGiteaRepoPRDetails(...args)

  getGiteaRepoPRChecks: GiteaSurface['getGiteaRepoPRChecks'] = async (...args) =>
    (await this.load()).getGiteaRepoPRChecks(...args)

  getGiteaRepoPRFiles: GiteaSurface['getGiteaRepoPRFiles'] = async (...args) =>
    (await this.load()).getGiteaRepoPRFiles(...args)

  getGiteaRepoPRDiff: GiteaSurface['getGiteaRepoPRDiff'] = async (...args) =>
    (await this.load()).getGiteaRepoPRDiff(...args)

  mergeGiteaRepoPR: GiteaSurface['mergeGiteaRepoPR'] = async (...args) =>
    (await this.load()).mergeGiteaRepoPR(...args)
}
