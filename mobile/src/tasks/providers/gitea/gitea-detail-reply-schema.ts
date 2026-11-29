import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../../../src/shared/validation/zod-salvage'
import {
  prStringList,
  prText
} from '../../../source-control/review/github-operations/github-pr-entity-reply-schema'

const giteaUser = z.looseObject({
  login: z.string(),
  avatarUrl: prText('avatarUrl')
})

// Null means the host found no such issue (or the number is a PR).
export const giteaIssueDetailSchema = z
  .looseObject({
    title: z.string(),
    body: prText('body'),
    state: z.enum(['open', 'closed']),
    labels: prStringList('labels'),
    assignees: salvagedOptional('assignees', salvagingArray(giteaUser))
  })
  .nullable()

export const giteaPullRequestDetailSchema = z
  .looseObject({
    title: z.string(),
    body: prText('body'),
    state: z.enum(['open', 'closed', 'merged', 'draft']),
    headSha: prText('headSha')
  })
  .nullable()

export const giteaCommentListSchema = salvagingArray(
  z.looseObject({
    id: z.number().finite(),
    body: z.string(),
    createdAt: prText('createdAt'),
    user: salvagedOptional('user', giteaUser)
  })
)

// Commit statuses; unknown states drop the row rather than guess its outcome.
export const giteaCheckListSchema = salvagingArray(
  z.looseObject({
    context: z.string(),
    state: z.enum(['success', 'failure', 'pending', 'error', 'warning']),
    targetUrl: prText('targetUrl')
  })
)
