import { expect, it } from 'vitest'
import { antigravityAutoReview } from './antigravity-auto-review'
import {
  ApprovalAutoReviewSchema,
  approvalAutoReviewText
} from '../../../shared/agent-session/requests/prompts/approval-auto-review'
const antigravityAutoReviewReason = (params: unknown, context?: { expectsAutoReview?: boolean }) =>
  antigravityAutoReview(params, context)?.decisionReason

it('keeps the native decision and trigger, omits unavailable in Ask mode, and surfaces unavailable when Auto review is expected or malformed', () => {
  expect(
    antigravityAutoReviewReason({
      _meta: {
        antigravity: {
          autoReview: {
            decision: 'escalated',
            mode: 'auto',
            trigger: {
              type: 'outside_workspace',
              detail: 'The file is outside the active workspace.'
            }
          }
        }
      }
    })
  ).toBe(
    'Antigravity automatic review: escalated (auto).\noutside_workspace: The file is outside the active workspace.'
  )
  const unavailable = 'Antigravity automatic review result and escalation reason are unavailable.'
  // Ask/Plan prompts without automatic-review metadata stay quiet instead of claiming unavailability.
  expect(antigravityAutoReviewReason({})).toBeUndefined()
  expect(antigravityAutoReviewReason({}, { expectsAutoReview: false })).toBeUndefined()
  // Auto / Accept-edits prompts without metadata (e.g. older agy) explicitly report unavailability.
  expect(antigravityAutoReviewReason({}, { expectsAutoReview: true })).toBe(unavailable)
  expect(
    antigravityAutoReviewReason({
      _meta: { antigravity: { autoReview: { decision: true, mode: 'auto' } } }
    })
  ).toBe(unavailable)
  expect(
    antigravityAutoReviewReason({
      _meta: {
        antigravity: {
          autoReview: {
            decision: 'approved',
            mode: 'auto',
            trigger: { type: 'review', detail: 'x'.repeat(2049) }
          }
        }
      }
    })
  ).toBe(unavailable)
})

it('round-trips review data and translates only Orca copy, preserving provider placeholders', () => {
  const review = ApprovalAutoReviewSchema.parse({
    provider: 'antigravity',
    result: {
      decision: '{{mode}}',
      mode: 'auto',
      trigger: { type: 'native_policy', detail: 'Original provider text.' }
    }
  })
  expect(approvalAutoReviewText(review)).toBe(
    'Antigravity automatic review: {{mode}} (auto).\nnative_policy: Original provider text.'
  )
  expect(
    approvalAutoReviewText(
      review,
      (_id, _fallback, values) =>
        `Проверка Antigravity: ${String(values?.decision)} (${String(values?.mode)}).`
    )
  ).toBe('Проверка Antigravity: {{mode}} (auto).\nnative_policy: Original provider text.')
})
