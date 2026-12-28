import { RuntimeAzureBoardsCommands } from '../integrations/azure-boards/runtime-azure-boards-commands'
import { RuntimeAzureDevOpsReviewCommands } from '../integrations/azure-boards/runtime-azure-devops-review-commands'
import { OrcaRuntimeWithFileCommands } from './runtime-file-command-state'

type AzureBoards = RuntimeAzureBoardsCommands
type AzureReview = RuntimeAzureDevOpsReviewCommands

/** Azure Boards and Azure DevOps pull request commands, kept apart from the repository command layer. */
export abstract class OrcaRuntimeWithAzureDevOpsCommands extends OrcaRuntimeWithFileCommands {
  protected readonly azureBoardsCommands = new RuntimeAzureBoardsCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo)
  })

  getAzureBoardsConnection(repo: string): ReturnType<AzureBoards['getAzureBoardsConnection']> {
    return this.azureBoardsCommands.getAzureBoardsConnection(repo)
  }

  getAzureBoardsWorkItem(
    repo: string,
    id: number
  ): ReturnType<AzureBoards['getAzureBoardsWorkItem']> {
    return this.azureBoardsCommands.getAzureBoardsWorkItem(repo, id)
  }

  listAzureBoardsWorkItemComments(
    repo: string,
    id: number,
    limit?: number
  ): ReturnType<AzureBoards['listAzureBoardsWorkItemComments']> {
    return this.azureBoardsCommands.listAzureBoardsWorkItemComments(repo, id, limit)
  }

  searchAzureBoardsWorkItems(
    repo: string,
    wiql: string,
    limit?: number
  ): ReturnType<AzureBoards['searchAzureBoardsWorkItems']> {
    return this.azureBoardsCommands.searchAzureBoardsWorkItems(repo, wiql, limit)
  }

  listAzureBoardsAssignedWorkItems(
    repo: string
  ): ReturnType<AzureBoards['listAzureBoardsAssignedWorkItems']> {
    return this.azureBoardsCommands.listAzureBoardsAssignedWorkItems(repo)
  }

  listAzureBoardsTeams(repo: string): ReturnType<AzureBoards['listAzureBoardsTeams']> {
    return this.azureBoardsCommands.listAzureBoardsTeams(repo)
  }

  addAzureBoardsWorkItemComment(
    ...args: Parameters<AzureBoards['addAzureBoardsWorkItemComment']>
  ): ReturnType<AzureBoards['addAzureBoardsWorkItemComment']> {
    return this.azureBoardsCommands.addAzureBoardsWorkItemComment(...args)
  }

  setAzureBoardsWorkItemState(
    ...args: Parameters<AzureBoards['setAzureBoardsWorkItemState']>
  ): ReturnType<AzureBoards['setAzureBoardsWorkItemState']> {
    return this.azureBoardsCommands.setAzureBoardsWorkItemState(...args)
  }

  setAzureBoardsWorkItemAssignee(
    ...args: Parameters<AzureBoards['setAzureBoardsWorkItemAssignee']>
  ): ReturnType<AzureBoards['setAzureBoardsWorkItemAssignee']> {
    return this.azureBoardsCommands.setAzureBoardsWorkItemAssignee(...args)
  }

  protected readonly azureDevOpsReviewCommands = new RuntimeAzureDevOpsReviewCommands({
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getLocalGitArgs: (repo) => this.getLocalGitExecutionOptionArgs(repo)
  })

  listAzureDevOpsPrsAwaitingReview(
    repo: string
  ): ReturnType<AzureReview['listAzureDevOpsPrsAwaitingReview']> {
    return this.azureDevOpsReviewCommands.listAzureDevOpsPrsAwaitingReview(repo)
  }

  listAzureDevOpsPrsForBranch(
    repo: string,
    branch: string
  ): ReturnType<AzureReview['listAzureDevOpsPrsForBranch']> {
    return this.azureDevOpsReviewCommands.listAzureDevOpsPrsForBranch(repo, branch)
  }

  getAzureDevOpsPr(repo: string, id: number): ReturnType<AzureReview['getAzureDevOpsPr']> {
    return this.azureDevOpsReviewCommands.getAzureDevOpsPr(repo, id)
  }

  listAzureDevOpsPrThreads(
    repo: string,
    id: number
  ): ReturnType<AzureReview['listAzureDevOpsPrThreads']> {
    return this.azureDevOpsReviewCommands.listAzureDevOpsPrThreads(repo, id)
  }

  listAzureDevOpsPrChecks(
    repo: string,
    id: number
  ): ReturnType<AzureReview['listAzureDevOpsPrChecks']> {
    return this.azureDevOpsReviewCommands.listAzureDevOpsPrChecks(repo, id)
  }

  listAzureDevOpsPrFiles(
    repo: string,
    id: number,
    sinceIteration?: number
  ): ReturnType<AzureReview['listAzureDevOpsPrFiles']> {
    return this.azureDevOpsReviewCommands.listAzureDevOpsPrFiles(repo, id, sinceIteration)
  }

  getAzureDevOpsPrBuild(
    ...args: Parameters<AzureReview['getAzureDevOpsPrBuild']>
  ): ReturnType<AzureReview['getAzureDevOpsPrBuild']> {
    return this.azureDevOpsReviewCommands.getAzureDevOpsPrBuild(...args)
  }

  addAzureDevOpsPrComment(
    ...args: Parameters<AzureReview['addAzureDevOpsPrComment']>
  ): ReturnType<AzureReview['addAzureDevOpsPrComment']> {
    return this.azureDevOpsReviewCommands.addAzureDevOpsPrComment(...args)
  }

  setAzureDevOpsPrVote(
    ...args: Parameters<AzureReview['setAzureDevOpsPrVote']>
  ): ReturnType<AzureReview['setAzureDevOpsPrVote']> {
    return this.azureDevOpsReviewCommands.setAzureDevOpsPrVote(...args)
  }
}
