import { expect, it } from 'vitest'
import { antigravityAutoReviewReason } from './antigravity-auto-review'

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
