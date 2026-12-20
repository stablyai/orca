import { getProjectGroupHeaderDragBucketKey } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'

// Pinned rows drag in a bucket of their own, named by a parent no row is.
export const PINNED_BOTS_PARENT = 'bots:pinned'
export const PINNED_BOTS_BUCKET = getProjectGroupHeaderDragBucketKey({
  parentGroupId: PINNED_BOTS_PARENT
})
