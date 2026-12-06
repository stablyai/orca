import type { ReactNode } from 'react'
import type { TaskCreateActionsModel } from '../task-list/use-mobile-tasks-task-create-actions'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'
import type { DetailCommentGroup } from '../mobile-tasks-view-state-types'

// The renderers' shape lives apart from their JSX module, so the state hooks' types stay off the UI graph.
export type DetailCommentRenderers = {
  renderCommentComposer: (args: {
    value: string
    onChangeText: (next: string) => void
    onSubmit: () => void
    disabled?: boolean
  }) => ReactNode
  renderDetailComment: (comment: DetailComment, options?: { nested?: boolean }) => ReactNode
  renderDetailCommentGroup: (group: DetailCommentGroup) => ReactNode
}

export type DetailCommentRenderersModel = TaskCreateActionsModel & DetailCommentRenderers
