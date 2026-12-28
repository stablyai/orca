import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { didAutomationPrecheckPass } from '../../../shared/automations/launch/automation-precheck'
import { runAutomationArtifactCheck } from './automation-artifact-check'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function fixture(
  cwd: string,
  artifactCheck: Automation['artifactCheck']
): {
  store: Parameters<typeof runAutomationArtifactCheck>[0]
  resolveTarget: () => AutomationRunTargetResult
} {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
  const automation = {
    id: 'auto-1',
    artifactCheck,
    executionTargetType: 'local',
    executionTargetId: 'local'
  } as Automation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
  const run = { id: 'run-1', automationId: 'auto-1' } as AutomationRun
  return {
    store: {
      listAutomations: () => [automation],
      listAutomationRuns: () => [run]
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only cwd.
    resolveTarget: () => ({ ok: true, cwd }) as AutomationRunTargetResult
  }
}

describe('runAutomationArtifactCheck', () => {
  it('returns null when the automation configured no check', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-check-'))
    dirs.push(dir)
    const { store, resolveTarget } = fixture(dir, null)
    const result = await runAutomationArtifactCheck(store, 'auto-1', 'run-1', resolveTarget)
    expect(result).toBeNull()
  })

  it('fails the check when the command succeeds overall but today’s file is missing', async () => {
    // The agent turn "succeeded"; only the artifact check can see the report was never written.
    const dir = mkdtempSync(join(tmpdir(), 'orca-check-'))
    dirs.push(dir)
    const { store, resolveTarget } = fixture(dir, {
      command: 'test -f report-2026-12-27.md',
      timeoutSeconds: 10
    })
    const result = await runAutomationArtifactCheck(store, 'auto-1', 'run-1', resolveTarget)
    expect(result).not.toBeNull()
    expect(result?.command).toBe('test -f report-2026-12-27.md')
    expect(didAutomationPrecheckPass(result)).toBe(false)
    expect(result?.exitCode).not.toBe(0)
  })

  it('passes once the dated artifact exists in the run target', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-check-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'report-2026-12-27.md'), 'done\n')
    const { store, resolveTarget } = fixture(dir, {
      command: 'test -f report-2026-12-27.md',
      timeoutSeconds: 10
    })
    const result = await runAutomationArtifactCheck(store, 'auto-1', 'run-1', resolveTarget)
    expect(didAutomationPrecheckPass(result)).toBe(true)
  })
})
