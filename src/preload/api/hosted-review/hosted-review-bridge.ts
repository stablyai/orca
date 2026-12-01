import type { CnbReviewApi } from '../../../shared/source-control/hosted-review/cnb-review-configuration'
import { ipcRenderer } from 'electron'
import type { HostedReviewForBranchArgs } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PreloadApi } from '../../api-types'

export const hostedReviewApi = {
  forBranch: (args: HostedReviewForBranchArgs) =>
    ipcRenderer.invoke('hostedReview:forBranch', args),
  getCreationEligibility: (args: unknown) =>
    ipcRenderer.invoke('hostedReview:getCreationEligibility', args),
  create: (args: unknown) => ipcRenderer.invoke('hostedReview:create', args),
  createStacked: (args: unknown) => ipcRenderer.invoke('hostedReview:createStacked', args)
} satisfies PreloadApi['hostedReview']

export const cnbReviewSettingsApi: CnbReviewApi = {
  configuration: () => ipcRenderer.invoke('cnbReview:configuration'),
  setRepository: (repo) => ipcRenderer.invoke('cnbReview:setRepository', repo),
  setToken: (token) => ipcRenderer.invoke('cnbReview:setToken', token),
  scopes: () => ipcRenderer.invoke('cnbReview:scopes'),
  files: (args) => ipcRenderer.invoke('cnbReview:files', args)
}
