import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'

export function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export function buildRuns(
  count: number,
  automationId: string,
  outputBytes: number
): AutomationRun[] {
  const content = 'x'.repeat(outputBytes)
  return Array.from({ length: count }, (_, i) => {
    const ts = 1_700_000_000_000 + i
    return {
      id: `run-${i}`,
      automationId,
      runNumber: i + 1,
      runContext: null,
      sourceContext: null,
      title: `Run ${i + 1}`,
      scheduledFor: ts,
      status: i === count - 1 ? 'dispatched' : 'completed',
      trigger: 'scheduled',
      workspaceId: null,
      workspaceDisplayName: null,
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: {
        format: 'plain_text',
        content,
        capturedAt: ts,
        truncated: false
      },
      precheckResult: null,
      usage: null,
      error: null,
      startedAt: ts,
      dispatchedAt: ts,
      createdAt: ts
    }
  })
}
