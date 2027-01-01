import { expect, it } from 'vitest'
import { createBackendBackgroundRunHold } from './backend-background-run-hold'

it('drops a dead core’s sleep blocker and ignores starts overtaken by a release', () => {
  let holds = 0
  const runs = createBackendBackgroundRunHold(() => {
    holds++
    return () => {
      holds--
    }
  })
  runs.update(1, true)
  expect(holds).toBe(1)
  runs.disconnect()
  expect(holds).toBe(0)
  runs.update(2, false)
  runs.update(1, true)
  expect(holds).toBe(0)
  runs.update(3, true)
  expect(holds).toBe(1)
})
