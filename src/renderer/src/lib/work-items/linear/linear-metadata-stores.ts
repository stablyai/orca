import type {
  LinearLabel,
  LinearMember,
  LinearWorkflowState
} from '../../../../../shared/linear/workspace-types'
import {
  clearMetadataRequestStore,
  createMetadataRequestStore
} from '../metadata/metadata-request-cache'

// Leaf module so cache invalidation in the store does not load the metadata hooks.
export const linearStateStore = createMetadataRequestStore<LinearWorkflowState[]>()
export const linearLabelStore = createMetadataRequestStore<LinearLabel[]>()
export const linearMemberStore = createMetadataRequestStore<LinearMember[]>()

export function clearLinearMetadataCache(): void {
  clearMetadataRequestStore(linearStateStore)
  clearMetadataRequestStore(linearLabelStore)
  clearMetadataRequestStore(linearMemberStore)
}
