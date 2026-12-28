import type {
  RuntimeAzureBoardsCommands,
  RuntimeAzureBoardsCommandsDeps
} from './runtime-azure-boards-commands'
import type { RuntimeAzureDevOpsReviewCommands } from './runtime-azure-devops-review-commands'

export type AzureBoardsCommandSurface = Pick<
  RuntimeAzureBoardsCommands,
  Exclude<keyof RuntimeAzureBoardsCommands, 'constructor'>
>

export type AzureDevOpsReviewCommandSurface = Pick<
  RuntimeAzureDevOpsReviewCommands,
  Exclude<keyof RuntimeAzureDevOpsReviewCommands, 'constructor'>
>

/** Loads a command class on first use; a failed import is retried by the next call. */
function lazyInstance<T>(load: () => Promise<T>): () => Promise<T> {
  let instance: Promise<T> | null = null
  return () =>
    (instance ??= load().catch((error: unknown) => {
      instance = null
      throw error
    }))
}

export class LazyRuntimeAzureBoardsCommands implements AzureBoardsCommandSurface {
  private readonly load: () => Promise<RuntimeAzureBoardsCommands>

  constructor(deps: RuntimeAzureBoardsCommandsDeps) {
    this.load = lazyInstance(() =>
      import('./runtime-azure-boards-commands').then(
        ({ RuntimeAzureBoardsCommands: Ctor }) => new Ctor(deps)
      )
    )
  }

  getAzureBoardsConnection: AzureBoardsCommandSurface['getAzureBoardsConnection'] = async (
    ...args
  ) => (await this.load()).getAzureBoardsConnection(...args)

  getAzureBoardsWorkItem: AzureBoardsCommandSurface['getAzureBoardsWorkItem'] = async (...args) =>
    (await this.load()).getAzureBoardsWorkItem(...args)

  listAzureBoardsWorkItemComments: AzureBoardsCommandSurface['listAzureBoardsWorkItemComments'] =
    async (...args) => (await this.load()).listAzureBoardsWorkItemComments(...args)

  searchAzureBoardsWorkItems: AzureBoardsCommandSurface['searchAzureBoardsWorkItems'] = async (
    ...args
  ) => (await this.load()).searchAzureBoardsWorkItems(...args)

  listAzureBoardsAssignedWorkItems: AzureBoardsCommandSurface['listAzureBoardsAssignedWorkItems'] =
    async (...args) => (await this.load()).listAzureBoardsAssignedWorkItems(...args)

  listAzureBoardsTeams: AzureBoardsCommandSurface['listAzureBoardsTeams'] = async (...args) =>
    (await this.load()).listAzureBoardsTeams(...args)

  addAzureBoardsWorkItemComment: AzureBoardsCommandSurface['addAzureBoardsWorkItemComment'] =
    async (...args) => (await this.load()).addAzureBoardsWorkItemComment(...args)

  setAzureBoardsWorkItemState: AzureBoardsCommandSurface['setAzureBoardsWorkItemState'] = async (
    ...args
  ) => (await this.load()).setAzureBoardsWorkItemState(...args)

  setAzureBoardsWorkItemAssignee: AzureBoardsCommandSurface['setAzureBoardsWorkItemAssignee'] =
    async (...args) => (await this.load()).setAzureBoardsWorkItemAssignee(...args)
}

export class LazyRuntimeAzureDevOpsReviewCommands implements AzureDevOpsReviewCommandSurface {
  private readonly load: () => Promise<RuntimeAzureDevOpsReviewCommands>

  constructor(deps: RuntimeAzureBoardsCommandsDeps) {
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
