import { expect, it } from 'vitest'
import { antigravityAutoReview } from './antigravity-auto-review'
import {
  ApprovalAutoReviewSchema,
  approvalAutoReviewText
} from '../../../shared/agent-session/requests/prompts/approval-auto-review'
const antigravityAutoReviewReason = (params: unknown) =>
  antigravityAutoReview(params).decisionReason

it('keeps the native decision and trigger without inventing an approval when the result is absent', () => {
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
  const unavailable = 'Antigravity did not report an automatic review result or escalation reason.'
  expect(antigravityAutoReviewReason({})).toBe(unavailable)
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
      (_id, _fallback, values) => `Проверка Antigravity: ${values?.decision} (${values?.mode}).`
    )
  ).toBe('Проверка Antigravity: {{mode}} (auto).\nnative_policy: Original provider text.')
})
