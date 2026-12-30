import * as z from 'zod'
import { translate } from '../../../i18n/mobile-i18n'
import type {
  GitLabAssignableUser,
  GitLabJobTraceResult,
  GitLabMRApprovalState,
  GitLabMRFile,
  GitLabPipeline,
  GitLabPipelineJob,
  GitLabProjectRef,
  GitLabWorkItem,
  GitLabWorkItemDetails,
  MRComment
} from '../../../../../src/shared/gitlab/gitlab-types'
import { salvagedOptional, salvagingArray } from '../../../../../src/shared/validation/zod-salvage'
import type { HostedReviewInfo } from '../../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import {
  CHECK_STATUS,
  MERGEABLE_STATE,
  REVIEW_DECISION,
  prCheckSummary,
  prCommentList,
  prCount,
  prFileSchema,
  prFlag,
  prNullableFlag,
  prNullableText,
  prRepoIdentity,
  prStringList,
  prText
} from '../github-operations/github-pr-entity-reply-schema'

export const HOSTED_REVIEW_PROVIDERS = [
  'github',
  'gitlab',
  'bitbucket',
  'azure-devops',
  'gitea',
  'unsupported'
] as const

const HOSTED_REVIEW_STATE = ['open', 'closed', 'merged', 'draft'] as const
export const MR_STATES = ['opened', 'closed', 'merged', 'locked', 'draft'] as const
const REVIEW_DECISIONS = ['approved', 'changes_requested', 'review_required'] as const

export const gitlabProjectRefSchema = z
  .looseObject({ host: z.string().min(1), path: z.string().min(1) })
  .transform((ref): GitLabProjectRef => ({ host: ref.host, path: ref.path }))

export const prConflictSummarySchema = z
  .looseObject({
    baseRef: prText('baseRef'),
    baseRemote: prText('baseRemote'),
    baseCommit: prText('baseCommit'),
    commitsBehind: prCount('commitsBehind'),
    files: salvagedOptional('files', salvagingArray(z.string())),
    localMergeState: salvagedOptional('localMergeState', z.literal('clean'))
  })
  .transform((summary) => ({
    baseRef: summary.baseRef ?? '',
    ...(summary.baseRemote ? { baseRemote: summary.baseRemote } : {}),
    baseCommit: summary.baseCommit ?? '',
    commitsBehind: summary.commitsBehind ?? 0,
    files: summary.files ?? [],
    ...(summary.localMergeState ? { localMergeState: summary.localMergeState } : {})
  }))

export const hostedReviewForBranchSchema = z
  .looseObject({
    provider: salvagedOptional('provider', z.enum(HOSTED_REVIEW_PROVIDERS)),
    number: prCount('number'),
    title: prText('title'),
    state: salvagedOptional('state', z.enum(HOSTED_REVIEW_STATE)),
    url: prText('url'),
    status: salvagedOptional('status', z.enum(CHECK_STATUS)),
    checksSummary: prCheckSummary('checksSummary'),
    updatedAt: prText('updatedAt'),
    mergeable: salvagedOptional('mergeable', z.enum(MERGEABLE_STATE)),
    reviewDecision: salvagedOptional('reviewDecision', z.enum(REVIEW_DECISION).nullable()),
    autoMergeEnabled: prFlag('autoMergeEnabled'),
    autoMergeAllowed: prNullableFlag('autoMergeAllowed'),
    mergeStateStatus: prNullableText('mergeStateStatus'),
    headSha: prText('headSha'),
    baseRefName: prText('baseRefName'),
    githubRepository: prRepoIdentity('githubRepository'),
    gitlabProject: salvagedOptional('gitlabProject', gitlabProjectRefSchema),
    conflictSummary: salvagedOptional('conflictSummary', prConflictSummarySchema)
  })
  .transform((review): HostedReviewInfo | null =>
    review.provider === undefined || review.number === undefined
      ? null
      : {
          provider: review.provider,
          number: review.number,
          title: review.title ?? '',
          state: review.state ?? 'open',
          url: review.url ?? '',
          status: review.status ?? 'pending',
          checksSummary: review.checksSummary,
          updatedAt: review.updatedAt ?? '',
          mergeable: review.mergeable ?? 'UNKNOWN',
          reviewDecision: review.reviewDecision,
          autoMergeEnabled: review.autoMergeEnabled,
          autoMergeAllowed: review.autoMergeAllowed,
          mergeStateStatus: review.mergeStateStatus,
          headSha: review.headSha,
          ...(review.baseRefName ? { baseRefName: review.baseRefName } : {}),
          ...(review.githubRepository ? { githubRepository: review.githubRepository } : {}),
          ...(review.gitlabProject ? { gitlabProject: review.gitlabProject } : {}),
          ...(review.conflictSummary ? { conflictSummary: review.conflictSummary } : {})
        }
  )
  .nullable()

const projectRefSchema = gitlabProjectRefSchema

export const gitlabUserSchema = z
  .looseObject({
    id: prCount('id'),
    username: z.string().min(1),
    name: prNullableText('name'),
    avatarUrl: prText('avatarUrl'),
    state: prNullableText('state')
  })
  .transform((user): GitLabAssignableUser => ({
    ...(user.id !== undefined ? { id: user.id } : {}),
    username: user.username,
    name: user.name ?? null,
    avatarUrl: user.avatarUrl ?? '',
    ...(user.state !== undefined ? { state: user.state } : {})
  }))

const gitlabPipelineSchema = z
  .looseObject({
    id: z.number().int().positive(),
    status: z.string(),
    checkStatus: salvagedOptional('checkStatus', z.enum(CHECK_STATUS)),
    webUrl: prNullableText('webUrl'),
    sha: prText('sha'),
    ref: prText('ref'),
    startedAt: prText('startedAt'),
    finishedAt: prText('finishedAt')
  })
  .transform((pipeline): GitLabPipeline => ({
    id: pipeline.id,
    status: pipeline.status,
    ...(pipeline.checkStatus ? { checkStatus: pipeline.checkStatus } : {}),
    webUrl: pipeline.webUrl ?? null,
    ...(pipeline.sha ? { sha: pipeline.sha } : {}),
    ...(pipeline.ref ? { ref: pipeline.ref } : {}),
    ...(pipeline.startedAt ? { startedAt: pipeline.startedAt } : {}),
    ...(pipeline.finishedAt ? { finishedAt: pipeline.finishedAt } : {})
  }))

export const gitlabPipelineJobSchema = z
  .looseObject({
    id: z.number().int().positive(),
    pipelineId: prCount('pipelineId'),
    name: z.string(),
    stage: prText('stage'),
    status: z.string(),
    allowFailure: prFlag('allowFailure'),
    webUrl: prNullableText('webUrl'),
    duration: salvagedOptional('duration', z.number().finite().nullable()),
    startedAt: prText('startedAt'),
    finishedAt: prText('finishedAt'),
    projectRef: salvagedOptional('projectRef', projectRefSchema)
  })
  .transform((job): GitLabPipelineJob => ({
    id: job.id,
    ...(job.pipelineId !== undefined ? { pipelineId: job.pipelineId } : {}),
    name: job.name,
    stage: job.stage ?? '',
    status: job.status,
    allowFailure: job.allowFailure ?? false,
    webUrl: job.webUrl ?? '',
    duration: job.duration ?? null,
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
    ...(job.projectRef ? { projectRef: job.projectRef } : {})
  }))

const gitlabApprovalRuleSchema = z.looseObject({
  id: z.number().finite(),
  name: z.string(),
  approvalsRequired: z.number().finite(),
  approved: z.boolean()
})

const gitlabApprovalStateSchema = z
  .looseObject({
    approvalsRequired: salvagedOptional('approvalsRequired', z.number().finite().nullable()),
    approvalsLeft: salvagedOptional('approvalsLeft', z.number().finite().nullable()),
    approvedBy: salvagedOptional('approvedBy', salvagingArray(gitlabUserSchema)),
    rules: salvagedOptional('rules', salvagingArray(gitlabApprovalRuleSchema))
  })
  .transform((state): GitLabMRApprovalState => ({
    approvalsRequired: state.approvalsRequired ?? null,
    approvalsLeft: state.approvalsLeft ?? null,
    approvedBy: state.approvedBy ?? [],
    rules: state.rules ?? []
  }))

const gitlabWorkItemSchema = z
  .looseObject({
    id: prText('id'),
    type: salvagedOptional('type', z.enum(['issue', 'mr'] as const)),
    number: prCount('number'),
    title: prText('title'),
    state: salvagedOptional('state', z.enum(MR_STATES)),
    url: prText('url'),
    labels: prStringList('labels'),
    updatedAt: prText('updatedAt'),
    author: prNullableText('author'),
    branchName: prText('branchName'),
    baseRefName: prText('baseRefName'),
    projectRef: salvagedOptional('projectRef', projectRefSchema),
    mergeable: salvagedOptional('mergeable', z.enum(MERGEABLE_STATE)),
    reviewDecision: salvagedOptional('reviewDecision', z.enum(REVIEW_DECISIONS).nullable())
  })
  .transform((item): Omit<GitLabWorkItem, 'repoId'> | null =>
    item.id === undefined || item.number === undefined || item.state === undefined
      ? null
      : {
          id: item.id,
          type: item.type ?? 'mr',
          number: item.number,
          title: item.title ?? '',
          state: item.state,
          url: item.url ?? '',
          labels: item.labels ?? [],
          updatedAt: item.updatedAt ?? '',
          author: item.author ?? null,
          ...(item.branchName ? { branchName: item.branchName } : {}),
          ...(item.baseRefName ? { baseRefName: item.baseRefName } : {}),
          ...(item.projectRef ? { projectRef: item.projectRef } : {}),
          ...(item.mergeable ? { mergeable: item.mergeable } : {}),
          ...(item.reviewDecision !== undefined ? { reviewDecision: item.reviewDecision } : {})
        }
  )

export const gitlabMrDetailsSchema = z
  .looseObject({
    item: gitlabWorkItemSchema,
    body: prText('body'),
    comments: prCommentList('comments'),
    headSha: prText('headSha'),
    baseSha: prText('baseSha'),
    startSha: prText('startSha'),
    files: salvagedOptional('files', salvagingArray(prFileSchema)),
    pipeline: salvagedOptional('pipeline', gitlabPipelineSchema),
    pipelineJobs: salvagedOptional('pipelineJobs', salvagingArray(gitlabPipelineJobSchema)),
    reviewers: salvagedOptional('reviewers', salvagingArray(gitlabUserSchema)),
    approvalState: salvagedOptional('approvalState', gitlabApprovalStateSchema),
    assignees: prStringList('assignees')
  })
  .transform((details): GitLabWorkItemDetails | null =>
    details.item === null
      ? null
      : {
          item: details.item,
          body: details.body ?? '',
          comments: (details.comments ?? []).map(
            ({ reactions: _reactions, ...rest }): MRComment => rest
          ),
          ...(details.headSha ? { headSha: details.headSha } : {}),
          ...(details.baseSha ? { baseSha: details.baseSha } : {}),
          ...(details.startSha ? { startSha: details.startSha } : {}),
          ...(details.files
            ? {
                files: details.files.map((file): GitLabMRFile => ({
                  path: file.path,
                  ...(file.oldPath ? { oldPath: file.oldPath } : {}),
                  status: file.status,
                  additions: file.additions,
                  deletions: file.deletions,
                  isBinary: file.isBinary
                }))
              }
            : {}),
          ...(details.pipeline ? { pipeline: details.pipeline } : {}),
          ...(details.pipelineJobs ? { pipelineJobs: details.pipelineJobs } : {}),
          ...(details.reviewers ? { reviewers: details.reviewers } : {}),
          ...(details.approvalState ? { approvalState: details.approvalState } : {}),
          ...(details.assignees ? { assignees: details.assignees } : {})
        }
  )
  .nullable()

export const gitlabJobTraceSchema: z.ZodType<GitLabJobTraceResult, unknown> = z.union([
  z
    .looseObject({ ok: z.literal(true), trace: z.string() })
    .transform((r) => ({ ok: true as const, trace: r.trace })),
  z.looseObject({ ok: z.literal(false), error: prText('error') }).transform((r) => ({
    ok: false as const,
    error:
      r.error ??
      translate('sourceControl.reviewErrors.failedToLoadJobLog', 'Failed to load job log')
  }))
])
