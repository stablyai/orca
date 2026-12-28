import type {
  AzureBoardsCommandSurface,
  AzureDevOpsReviewCommandSurface
} from './lazy-runtime-azure-devops-commands'

/** `orca azure-boards` and `orca azure-devops pr`: each loads its Azure DevOps clients on first use. */
export type RuntimeAzureDevOpsCommandSurface = AzureBoardsCommandSurface &
  AzureDevOpsReviewCommandSurface

type RuntimeAzureDevOpsCommandOwners = {
  azureBoards: AzureBoardsCommandSurface
  azureDevOpsReviews: AzureDevOpsReviewCommandSurface
}

export function installRuntimeAzureDevOpsCommandSurface(
  target: RuntimeAzureDevOpsCommandSurface,
  { azureBoards: boards, azureDevOpsReviews: reviews }: RuntimeAzureDevOpsCommandOwners
): void {
  Object.assign(target, {
    getAzureBoardsConnection: boards.getAzureBoardsConnection,
    getAzureBoardsWorkItem: boards.getAzureBoardsWorkItem,
    listAzureBoardsWorkItemComments: boards.listAzureBoardsWorkItemComments,
    searchAzureBoardsWorkItems: boards.searchAzureBoardsWorkItems,
    listAzureBoardsAssignedWorkItems: boards.listAzureBoardsAssignedWorkItems,
    listAzureBoardsTeams: boards.listAzureBoardsTeams,
    addAzureBoardsWorkItemComment: boards.addAzureBoardsWorkItemComment,
    setAzureBoardsWorkItemState: boards.setAzureBoardsWorkItemState,
    setAzureBoardsWorkItemAssignee: boards.setAzureBoardsWorkItemAssignee,
    listAzureDevOpsPrsAwaitingReview: reviews.listAzureDevOpsPrsAwaitingReview,
    listAzureDevOpsPrsForBranch: reviews.listAzureDevOpsPrsForBranch,
    getAzureDevOpsPr: reviews.getAzureDevOpsPr,
    listAzureDevOpsPrThreads: reviews.listAzureDevOpsPrThreads,
    listAzureDevOpsPrChecks: reviews.listAzureDevOpsPrChecks,
    listAzureDevOpsPrFiles: reviews.listAzureDevOpsPrFiles,
    addAzureDevOpsPrComment: reviews.addAzureDevOpsPrComment,
    setAzureDevOpsPrVote: reviews.setAzureDevOpsPrVote,
    getAzureDevOpsPrBuild: reviews.getAzureDevOpsPrBuild
  } satisfies RuntimeAzureDevOpsCommandSurface)
}
