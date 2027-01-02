import type { RuntimeAzureDevOpsCommandsDeps } from './azure-devops-repo-selector'
import type { RuntimeAzureDevOpsReviewCommands } from './runtime-azure-devops-review-commands'

type AzureDevOpsReviewCommandSurface = Pick<
  RuntimeAzureDevOpsReviewCommands,
  Exclude<keyof RuntimeAzureDevOpsReviewCommands, 'constructor'>
>

/** Loads a command class on first use; a failed import is retried by the next call. */
export function lazyInstance<T>(load: () => Promise<T>): () => Promise<T> {
  let instance: Promise<T> | null = null
  return () =>
    (instance ??= load().catch((error: unknown) => {
      instance = null
      throw error
    }))
}

export class LazyRuntimeAzureDevOpsReviewCommands implements AzureDevOpsReviewCommandSurface {
  private readonly load: () => Promise<RuntimeAzureDevOpsReviewCommands>

  constructor(deps: RuntimeAzureDevOpsCommandsDeps) {
    this.load = lazyInstance(() =>
      import('./runtime-azure-devops-review-commands').then(
        ({ RuntimeAzureDevOpsReviewCommands: Ctor }) => new Ctor(deps)
      )
    )
  }

  listAzureDevOpsPrsAwaitingReview: AzureDevOpsReviewCommandSurface['listAzureDevOpsPrsAwaitingReview'] =
    async (...args) => (await this.load()).listAzureDevOpsPrsAwaitingReview(...args)

  listAzureDevOpsPrsForBranch: AzureDevOpsReviewCommandSurface['listAzureDevOpsPrsForBranch'] =
    async (...args) => (await this.load()).listAzureDevOpsPrsForBranch(...args)

  getAzureDevOpsPr: AzureDevOpsReviewCommandSurface['getAzureDevOpsPr'] = async (...args) =>
    (await this.load()).getAzureDevOpsPr(...args)

  listAzureDevOpsPrThreads: AzureDevOpsReviewCommandSurface['listAzureDevOpsPrThreads'] = async (
    ...args
  ) => (await this.load()).listAzureDevOpsPrThreads(...args)

  listAzureDevOpsPrChecks: AzureDevOpsReviewCommandSurface['listAzureDevOpsPrChecks'] = async (
    ...args
  ) => (await this.load()).listAzureDevOpsPrChecks(...args)

  listAzureDevOpsPrFiles: AzureDevOpsReviewCommandSurface['listAzureDevOpsPrFiles'] = async (
    ...args
  ) => (await this.load()).listAzureDevOpsPrFiles(...args)

  addAzureDevOpsPrComment: AzureDevOpsReviewCommandSurface['addAzureDevOpsPrComment'] = async (
    ...args
  ) => (await this.load()).addAzureDevOpsPrComment(...args)

  setAzureDevOpsPrVote: AzureDevOpsReviewCommandSurface['setAzureDevOpsPrVote'] = async (...args) =>
    (await this.load()).setAzureDevOpsPrVote(...args)

  getAzureDevOpsPrBuild: AzureDevOpsReviewCommandSurface['getAzureDevOpsPrBuild'] = async (
    ...args
  ) => (await this.load()).getAzureDevOpsPrBuild(...args)
}
