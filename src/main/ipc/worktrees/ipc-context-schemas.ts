import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ListDetectedWorktreesArgs } from '../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { WorkspaceLinkedItemSchema } from '../../../shared/workspace-attachments/workspace-linked-item-schema'
import { WorkspaceAttachmentsSchema } from '../../../shared/workspace-attachments/workspace-attachment-schema'
import { TaskSourceContextSchema } from '../../../shared/work-items/task-source-context-schema'
import { isWorkspaceLinkedItemSourceContextMatch } from '../../../shared/workspace-attachments/workspace-linked-item-source-context'

export type DetectedWorktreeRequestArgs = { repoId: string } | ListDetectedWorktreesArgs

export const NullableWorkspaceLinkedItemSchema = lazyZodSchema(() =>
  WorkspaceLinkedItemSchema.nullable()
)
export const NullableTaskSourceContextSchema = lazyZodSchema(() =>
  TaskSourceContextSchema.nullable()
)

export function normalizeLinkedWorkItemFields<
  T extends {
    linkedWorkItem?: unknown
    linkedItems?: unknown
    linkedItemsBase?: unknown
    linkedItemsSelectionChanged?: boolean
    linkedTaskSourceContext?: unknown
  }
>(input: T): T {
  if (
    input.linkedItemsSelectionChanged !== undefined &&
    typeof input.linkedItemsSelectionChanged !== 'boolean'
  ) {
    throw new Error('Invalid attachment selection mutation')
  }
  const linkedWorkItem =
    input.linkedWorkItem === undefined
      ? undefined
      : NullableWorkspaceLinkedItemSchema.parse(input.linkedWorkItem)
  const linkedTaskSourceContext =
    input.linkedTaskSourceContext === undefined
      ? undefined
      : NullableTaskSourceContextSchema.parse(input.linkedTaskSourceContext)
  if (
    linkedWorkItem &&
    linkedTaskSourceContext &&
    !isWorkspaceLinkedItemSourceContextMatch(linkedWorkItem, linkedTaskSourceContext)
  ) {
    throw new Error('Linked work item and source context identities must match')
  }
  return {
    ...input,
    ...(input.linkedItems !== undefined
      ? { linkedItems: WorkspaceAttachmentsSchema.parse(input.linkedItems) }
      : {}),
    ...(input.linkedItemsBase !== undefined
      ? { linkedItemsBase: WorkspaceAttachmentsSchema.parse(input.linkedItemsBase) }
      : {}),
    ...(linkedWorkItem !== undefined ? { linkedWorkItem } : {}),
    ...(linkedTaskSourceContext !== undefined ? { linkedTaskSourceContext } : {})
  }
}
