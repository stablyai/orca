import { expect, it } from 'vitest'
import { statusMigrationPlan } from './bot-memory-status-migration'

it("never moves an owner's rule written with full-width colons", () => {
  const status = '- 2026-12-23：PR #4417 merged, round 2 pending'
  const rules = [
    '- 2026-12-23：Rule：never merge PR #4417 while review is pending',
    '- 2026-12-23：Decided：PR #4417 stays pending until QA',
    '- 2026-12-23：PR #4417 pending：never merge'
  ]
  const plan = statusMigrationPlan([status, ...rules].join('\n'), '2026-12-24')
  expect(plan?.change.removed.map(({ line }) => line)).toEqual([status])
})
