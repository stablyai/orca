import type { Store } from '../../persistence/loading-store/store'

export type RuntimeStoreProjectGroups = {
  getProjectGroups?: Store['getProjectGroups']
  createProjectGroup?: Store['createProjectGroup']
  updateProjectGroup?: Store['updateProjectGroup']
  updateProjectGroups?: Store['updateProjectGroups']
  setProjectGroupParents?: Store['setProjectGroupParents']
  deleteProjectGroup?: Store['deleteProjectGroup']
  moveProjectToGroup?: Store['moveProjectToGroup']
  getProjectGroup?: Store['getProjectGroup']
}
