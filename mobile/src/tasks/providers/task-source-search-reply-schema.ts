import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '#shared/validation/zod-salvage'
import { prMergeMethodSettings } from '../../source-control/review/github-operations/github-pr-entity-reply-schema'
import { linearIssueRowSchema } from '../item-detail/task-item-detail-reply-schema'

// Keep guarded identity fields optional; labels are the unguarded exception shared by both provider editors.

const itemText = (name: string) => salvagedOptional(name, z.string())
const itemCount = (name: string) => salvagedOptional(name, z.number())

const workItemRow = z.looseObject({
  id: itemText('id'),
  type: itemText('type'),
  number: itemCount('number'),
  title: itemText('title'),
  state: itemText('state'),
  url: itemText('url'),
  updatedAt: itemText('updatedAt'),
  // Label editors call filter unguarded; drop rows without the list.
  labels: salvagingArray(z.string()),
  // Explicit null author renders differently from unreported author.
  author: salvagedOptional('author', z.string().nullable()),
  mergeMethodSettings: prMergeMethodSettings('mergeMethodSettings')
})

// items is mapped unguarded; banner fields retain their own per-member checks and partial-success data.
export const taskGitHubWorkItemListSchema = z.looseObject({
  items: salvagingArray(workItemRow),
  sources: z.unknown().optional(),
  errors: z.unknown().optional(),
  issueSourceFellBack: z.unknown().optional()
})

const taskGitHubWorkItemListBatchEntrySchema = z.looseObject({
  items: salvagingArray(workItemRow),
  errors: z.unknown().optional(),
  error: salvagedOptional('error', z.string())
})

// Positional results align 1:1 with the requested queries; reject malformed array entries rather than shifting sections.
export const taskGitHubWorkItemListBatchSchema = z.looseObject({
  results: z.array(taskGitHubWorkItemListBatchEntrySchema),
  sources: z.unknown().optional(),
  issueSourceFellBack: z.unknown().optional()
})

// GitLab can return items with an in-band not_found error; require items without making optional error fatal.
export const taskGitLabWorkItemListSchema = z.looseObject({
  items: salvagingArray(workItemRow),
  error: salvagedOptional(
    'error',
    z.looseObject({ type: itemText('type'), message: itemText('message') })
  )
})

const linearIssueListErrorSchema = z.looseObject({
  type: itemText('type'),
  message: itemText('message'),
  workspaceId: itemText('workspaceId'),
  workspaceName: itemText('workspaceName')
})

export type LinearIssueListError = z.output<typeof linearIssueListErrorSchema>

export const LINEAR_ISSUE_LIST_FAILURE_MESSAGE = 'Unable to load Linear issues. Try again.'

// Linear search answers with a bare array; Linear lists answer with an items envelope whose `errors`
// name the workspaces that could not be read. Keep them both so a failed read is not an empty list.
export const taskLinearIssueListSchema = z.union([
  salvagingArray(linearIssueRowSchema).transform((items) => ({
    items,
    errors: [] as LinearIssueListError[]
  })),
  z
    .looseObject({
      items: salvagingArray(linearIssueRowSchema),
      errors: salvagedOptional('errors', salvagingArray(linearIssueListErrorSchema))
    })
    .transform((reply) => ({ items: reply.items, errors: reply.errors ?? [] }))
])

/** The message a Linear list read that named failures shows, or null when every workspace answered. */
export function linearIssueListFailure(reply: {
  errors: readonly LinearIssueListError[]
}): string | null {
  return reply.errors.length > 0 ? LINEAR_ISSUE_LIST_FAILURE_MESSAGE : null
}

// Preserve null when no work item matches; use the same provider row as lists, whose number supplies GitLab iid params.
export const taskWorkItemLookupSchema = workItemRow.nullable()
