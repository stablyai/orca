import { expect, it } from 'vitest'
import { salvageCandidateTest } from './bot-memory-salvage'
import { statusMigrationPlan } from './bot-memory-status-migration'

it("never moves an owner's rule written with full-width colons", () => {
  const status = '- 2026-12-23：PR #4417 merged, round 2 pending'
  const rules = [
    '- 2026-12-23：Rule：never merge PR #4417 while review is pending',
    '- 2026-12-23：Decided：PR #4417 stays pending until QA',
    '- 2026-12-23：PR #4417 pending：never merge',
    '- 2026-12-23：Decided（orca）：PR #4417 stays pending until QA',
    '- 2026-12-23：PR #4417 pending，never merge',
    '- 2026-12-23：Dana：ship PR #4417 while QA is pending'
  ]
  const plan = statusMigrationPlan(
    [status, ...rules].join('\n'),
    '2026-12-24',
    salvageCandidateTest(['Dana'])
  )
  expect(plan?.change.removed.map(({ line }) => line)).toEqual([status])
})

it("never moves an owner's rule written with ASCII or full-width pipes", () => {
  const status = '- 2026-12-29｜PR #4417 merged, round 2 pending'
  const rules = [
    '- 2026-12-29 | Rule: never merge PR #4417 while review is pending',
    '- 2026-12-29 ｜ Prefers: keep PR #4417 pending until QA',
    '- 2026-12-29｜Decided（orca）：PR #4417 stays pending until QA',
    '- 2026-12-29|PR #4417 pending | never merge',
    '- 2026-12-29｜PR #4417 pending｜never merge'
  ]
  const plan = statusMigrationPlan(
    [status, ...rules].join('\n'),
    '2026-12-30',
    salvageCandidateTest(['Dana'])
  )
  expect(plan?.change.removed.map(({ line }) => line)).toEqual([status])
})
