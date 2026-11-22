// The C1 fake's run, task, inspection and approval routes (DESIGN 5.1).
import {
  APPROVAL,
  RUN,
  T0,
  USER_A,
  publication,
  runSummary,
  task as sampleTask,
  workspace
} from '../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import type { C1FakeContext, C1FakeRoute, Json } from './cloud-bots-c1-fake-routes.test-fixture'
import { sample } from './cloud-bots-c1-fake-routes.test-fixture'

export function c1FakeRunRoutes(ctx: C1FakeContext): C1FakeRoute[] {
  const { answer, error, idempotent, approval } = ctx
  return [
    [
      'GET',
      /^\/v1\/cloud-bots\/runs$/,
      () => answer(200, { runs: [runSummary], nextBefore: null })
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/runs\/(cbr_[0-9a-f]{24})$/,
      (m) =>
        m[1] === RUN ? answer(200, sample('RunDetail')) : error(404, 'not_found', 'No such run.')
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/runs\/(cbr_[0-9a-f]{24})\/stop$/,
      (_m, body) =>
        idempotent('stop', body, () => ({
          status: 200,
          body: { run: { ...runSummary, phase: 'stopped' } }
        }))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/([a-z0-9-]+)\/retry$/,
      (_m, body) =>
        body.seenAttemptNo === sampleTask.currentAttemptNo
          ? idempotent('retry', body, () => ({
              status: 200,
              body: { task: { ...sampleTask, state: 'ready', currentAttemptNo: 2 } }
            }))
          : error(409, 'attempt_seen_mismatch', 'Another attempt started.')
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/([a-z0-9-]+)\/publish$/,
      (_m, body) => idempotent('publish', body, () => ({ status: 200, body: { publication } }))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/([a-z0-9-]+)\/merge\/cancel$/,
      (_m, body) =>
        idempotent('merge-cancel', body, () => ({
          status: 200,
          body: {
            publication: {
              ...publication,
              merge: { mode: 'when_green', state: 'merge_disarmed', disarmedBy: 'orca' }
            }
          }
        }))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/([a-z0-9-]+)\/takeover$/,
      (_m, body) =>
        idempotent('takeover', body, () => ({
          status: 200,
          body: { workspace: { takeoverState: 'fencing', writerGeneration: 2 } }
        }))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/([a-z0-9-]+)\/handback$/,
      (_m, body) =>
        body.expectedWriterGeneration === 2
          ? idempotent('handback', body, () => ({ status: 200, body: { workspace } }))
          : error(409, 'writer_generation_mismatch', 'The writer changed.')
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/[a-z0-9-]+\/inspect\/tree$/,
      () => answer(200, sample('InspectTreeResponse'))
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/[a-z0-9-]+\/inspect\/blob$/,
      () => answer(200, sample('InspectBlobResponse'))
    ],
    [
      'GET',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/tasks\/[a-z0-9-]+\/review-diff$/,
      () => answer(200, sample('ReviewDiffResponse'))
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/runs\/cbr_[0-9a-f]{24}\/workspaces\/cbw_[0-9a-f]{24}\/access$/,
      () => error(409, 'takeover_not_active', 'Take over the workspace first.')
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/approvals\/(cbp_[0-9a-f]{24})\/decision$/,
      (m, body) => {
        if (m[1] !== APPROVAL) {
          return error(404, 'not_found', 'No such approval.')
        }
        const binding = approval.binding as Json
        if (
          body.expectedHeadSha !== binding.headSha ||
          body.expectedDiffSha256 !== binding.diffSha256
        ) {
          return error(409, 'approval_stale', 'The diff changed since you opened it.')
        }
        return idempotent('decision', body, () => {
          approval.state = body.decision === 'approve' ? 'approved' : 'rejected'
          approval.decidedByUserId = USER_A
          approval.decidedAt = T0 + 9000
          approval.decision = body.decision
          return { status: 200, body: { approval } }
        })
      }
    ],
    [
      'POST',
      /^\/v1\/cloud-bots\/approvals\/(cbp_[0-9a-f]{24})\/answer$/,
      () =>
        approval.kind === 'question'
          ? answer(200, { approval })
          : error(409, 'not_a_question', 'That is a review, not a question.')
    ]
  ]
}
