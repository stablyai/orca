import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import {
  recordRolloutPayload,
  resetRolloutConfigForTests
} from '../../../updater/rollout/rollout-flags'
import {
  journalTextTailWritesForLaunch,
  watchJournalTextTailRollout
} from './journal-text-tail-rollout'

const dirs: string[] = []

afterEach(() => {
  resetRolloutConfigForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('defaults appended text writes on and applies its kill switch to a running writer', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'orca-text-tail-rollout-'))
  dirs.push(userData)
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '1.4.290',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const applied: boolean[] = []
  const stop = watchJournalTextTailRollout(true, (enabled) => applied.push(enabled))
  try {
    expect(journalTextTailWritesForLaunch()).toBe(true)
    await recordRolloutPayload({
      rollout: { version: 1, flags: { 'journal-text-tail-writes': { state: 'off' } } }
    })
    expect(journalTextTailWritesForLaunch()).toBe(false)
    expect(applied).toEqual([false])
  } finally {
    stop()
  }
})
