import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../../src/shared/validation/zod-salvage'
import {
  CHECK_STATUS,
  MERGEABLE_STATE,
  PR_STATE,
  prCheckSummary,
  prCount,
  prFlag,
  prNullableFlag,
  prNullableText,
  prStringList,
  prText,
  prRepoIdentity
} from '../../source-control/review/github-operations/github-pr-entity-reply-schema'
import { MR_STATES } from '../../source-control/review/pull-request/mobile-gitlab-mr-schemas'
import {
  assignableUserListSchema,
  detailCheckListSchema,
  detailCommentListSchema,
  detailFileListSchema,
  reviewSummaryListSchema,
  signedImageUrls
} from '../task-provider-entity-reply-schema'

// Consumers default every field; preserve reviewDecision null for their own row-fallback policy.
export const githubWorkItemDetailSchema = z
  .looseObject({
    body: prText('body'),
    bodyUnavailable: prFlag('bodyUnavailable'),
    bodyImageUrls: signedImageUrls('bodyImageUrls'),
    comments: salvagedOptional('comments', detailCommentListSchema),
    commentsLoaded: prFlag('commentsLoaded'),
    item: salvagedOptional(
      'item',
      z.looseObject({
        url: z.string(),
        number: z.number(),
        type: z.enum(['issue', 'pr']),
        prRepo: prRepoIdentity('prRepo'),
        title: prText('title'),
        state: salvagedOptional('state', z.enum(PR_STATE)),
        updatedAt: prText('updatedAt'),
        mergeable: salvagedOptional('mergeable', z.enum(MERGEABLE_STATE)),
        mergeStateStatus: prNullableText('mergeStateStatus'),
        mergeQueueRequired: prNullableFlag('mergeQueueRequired'),
        autoMergeEnabled: prFlag('autoMergeEnabled'),
        checksSummary: prCheckSummary('checksSummary'),
        labels: prStringList('labels'),
        reviewDecision: prNullableText('reviewDecision'),
        reviewRequests: salvagedOptional('reviewRequests', assignableUserListSchema),
        latestReviews: salvagedOptional('latestReviews', reviewSummaryListSchema)
      })
    ),
    assignees: prStringList('assignees'),
    headSha: prText('headSha'),
    baseSha: prText('baseSha'),
    pullRequestId: prText('pullRequestId'),
    checks: salvagedOptional('checks', detailCheckListSchema),
    files: salvagedOptional('files', detailFileListSchema)
  })
  .nullable()

// Unknown mergeable values become absent so no unsupported host state changes merge affordances.
export const gitlabWorkItemDetailSchema = z
  .looseObject({
    body: prText('body'),
    comments: salvagedOptional('comments', detailCommentListSchema),
    item: salvagedOptional(
      'item',
      z.looseObject({
        number: prCount('number'),
        type: salvagedOptional('type', z.enum(['issue', 'mr'])),
        url: prText('url'),
        title: prText('title'),
        state: salvagedOptional('state', z.enum(MR_STATES)),
        updatedAt: prText('updatedAt'),
        labels: prStringList('labels'),
        mergeable: salvagedOptional('mergeable', z.enum(MERGEABLE_STATE))
      })
    ),
    assignees: prStringList('assignees'),
    headSha: prText('headSha'),
    pipeline: salvagedOptional(
      'pipeline',
      z.looseObject({
        id: z.number().int().positive(),
        status: z.string(),
        checkStatus: salvagedOptional('checkStatus', z.enum(CHECK_STATUS)),
        webUrl: prNullableText('webUrl')
      })
    ),
    pipelineJobs: salvagedOptional(
      'pipelineJobs',
      salvagingArray(
        z.looseObject({
          id: prCount('id'),
          name: z.string(),
          stage: z.string(),
          status: z.string(),
          allowFailure: salvagedOptional('allowFailure', z.boolean()),
          webUrl: prNullableText('webUrl'),
          duration: salvagedOptional('duration', z.number().finite().nullable())
        })
      )
    ),
    reviewers: salvagedOptional('reviewers', z.array(z.unknown())),
    approvalState: salvagedOptional(
      'approvalState',
      z.looseObject({
        approvalsRequired: z.number().finite().nullable(),
        approvalsLeft: z.number().finite().nullable()
      })
    )
  })
  .nullable()

// Linear mapping reads identity, team and state unguarded; share this row schema with search/list.
// Preserve null estimate as no estimate, distinct from a host that did not report it.
export const linearIssueRowSchema = z.looseObject({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  url: z.string(),
  createdAt: prText('createdAt'),
  updatedAt: z.string(),
  priority: z.number().finite(),
  labels: salvagingArray(z.string()),
  state: z.looseObject({
    name: z.string(),
    type: z.string(),
    color: z.string(),
    position: salvagedOptional('position', z.number().finite())
  }),
  team: z.looseObject({ id: z.string(), name: z.string(), key: z.string() }),
  workspaceId: prText('workspaceId'),
  workspaceName: prText('workspaceName'),
  description: prText('description'),
  descriptionImageUrls: signedImageUrls('descriptionImageUrls'),
  labelIds: prStringList('labelIds'),
  estimate: salvagedOptional('estimate', z.number().finite().nullable()),
  assignee: salvagedOptional(
    'assignee',
    z.looseObject({ id: prText('id'), displayName: z.string() })
  ),
  project: salvagedOptional(
    'project',
    z.looseObject({
      id: z.string(),
      name: z.string(),
      url: prText('url'),
      color: prText('color')
    })
  ),
  subIssues: salvagedOptional(
    'subIssues',
    salvagingArray(
      z.looseObject({
        id: z.string(),
        identifier: z.string(),
        title: z.string(),
        url: z.string()
      })
    )
  )
})

export const linearIssueSchema = linearIssueRowSchema.nullable()

// Nullish comments mean no comments at the consumer, not a failed issue read.
export const linearIssueCommentsSchema = detailCommentListSchema.nullish()

// Drop malformed label elements so the picker cannot render undefined chips.
export const githubRepoLabelsSchema = salvagingArray(z.string())

export const githubAssignableUsersSchema = assignableUserListSchema

// Picker identity/name/type are read unguarded; color has a row fallback.
export const linearTeamStatesSchema = salvagingArray(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    color: prText('color'),
    position: salvagedOptional('position', z.number().finite())
  })
)

// Hydration and composer share team identity requirements but differ on refusal policy.
export const linearTeamsSchema = salvagingArray(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    key: z.string(),
    workspaceId: prText('workspaceId'),
    workspaceName: prText('workspaceName')
  })
)
