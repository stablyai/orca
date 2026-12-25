import { describe, expect, it } from 'vitest'
import { runSchema } from './automation-reply-schema'

const run = {
  id: 'run-1',
  automationId: 'a-1',
  title: 'Nightly',
  status: 'skipped_precheck',
  trigger: 'schedule',
  scheduledFor: 1,
  createdAt: 1,
  startedAt: null,
  dispatchedAt: null,
  workspaceId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  error: null,
  outputSnapshot: null,
  usage: null
}

describe('runSchema precheckResult', () => {
  it("keeps the precheck's exit code, and still reads a run from an older host without one", () => {
    const current = runSchema.parse({
      ...run,
      precheckResult: { stdout: '', stderr: 'bad', command: 'check', exitCode: 2 }
    })
    expect(current.precheckResult?.exitCode).toBe(2)

    const older = runSchema.parse({
      ...run,
      precheckResult: { stdout: '', stderr: 'bad', command: 'check' }
    })
    expect(older.precheckResult).toEqual({ stdout: '', stderr: 'bad', command: 'check' })
  })
})
