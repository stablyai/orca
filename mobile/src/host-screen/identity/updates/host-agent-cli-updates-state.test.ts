import { expect, it } from 'vitest'
import {
  applyHostCliCheckAnswer,
  createHostEntry,
  markOutcomeUnknown,
  snapshotCliRuns,
  withRunState
} from './host-agent-cli-updates-state'

it('keeps a late failure when an earlier version check reports current in the same tick', () => {
  const entry = createHostEntry()
  entry.state = markOutcomeUnknown(entry.state, 'codex', {
    phase: 'failed',
    output: 'timeout',
    finishedAt: 1
  })
  const sent = snapshotCliRuns(entry)
  const failed = withRunState(entry.state, 'codex', {
    phase: 'failed',
    output: 'installer exited 43',
    finishedAt: 2
  })
  const result = applyHostCliCheckAnswer(failed, entry.events, ['codex'], [], [], sent, 2)
  expect(result.unknown).toEqual({})
  expect(result.runs.codex).toMatchObject({ phase: 'failed', output: 'installer exited 43' })
})
