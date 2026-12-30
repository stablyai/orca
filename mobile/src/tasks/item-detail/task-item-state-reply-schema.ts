import * as z from 'zod'
import {
  prCount,
  prFlag,
  prText
} from '../../source-control/review/github-operations/github-pr-entity-reply-schema'
import { taskMutationEnvelopeSchema } from '../task-provider-entity-reply-schema'

// Require the result container; issue-create consumers already guard each member and build their own fallbacks.
export const hostedIssueCreatedSchema = z.looseObject({
  ok: prFlag('ok'),
  error: prText('error'),
  number: prCount('number'),
  url: prText('url')
})

// Missing id/identifier is an in-band create failure the caller words, not a decode failure.
export const linearIssueCreatedSchema = z.looseObject({
  ok: prFlag('ok'),
  error: prText('error'),
  id: prText('id'),
  identifier: prText('identifier'),
  title: prText('title'),
  url: prText('url')
})

// Task writes share direct ok/error readers; session readers expose a different discriminated verdict.
export const taskItemMutationSchema = taskMutationEnvelopeSchema

// Preserve `queued` from stacked PR merges so enqueued PRs stay open in saved lists.
export const githubPullRequestMergeSchema = z.looseObject({
  ok: prFlag('ok'),
  error: prText('error'),
  queued: prFlag('queued')
})

// `autoMerge` means only scheduled: GitLab merges once the pipeline succeeds.
export const gitlabMergeRequestMergeSchema = z.looseObject({
  ok: prFlag('ok'),
  error: prText('error'),
  autoMerge: prFlag('autoMerge')
})
