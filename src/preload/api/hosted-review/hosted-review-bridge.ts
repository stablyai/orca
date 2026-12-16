import { ipcRenderer } from 'electron'
import type { HostedReviewForBranchArgs } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PreloadApi } from '../../api-types'

export const hostedReviewApi = {
  cancelCnbTasks: (requestId) => ipcRenderer.invoke('hostedReview:cancelCnbTasks', requestId),
  listCnbTasks: (args, requestId) =>
    ipcRenderer.invoke('hostedReview:listCnbTasks', args, requestId),
  forBranch: (args: HostedReviewForBranchArgs) =>
    ipcRenderer.invoke('hostedReview:forBranch', args),
  getCreationEligibility: (args: unknown) =>
    ipcRenderer.invoke('hostedReview:getCreationEligibility', args),
  create: (args: unknown) => ipcRenderer.invoke('hostedReview:create', args),
  createStacked: (args: unknown) => ipcRenderer.invoke('hostedReview:createStacked', args)
} satisfies PreloadApi['hostedReview']
