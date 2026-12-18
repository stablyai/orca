import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { CrashReportStore } from '../../crash-reporting/reports/crash-report-store'
import { recordRendererErrorReport } from './crash-reporting-renderer-error-report'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0' } }))

it('caps the error name without splitting an emoji that straddles the limit', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'renderer-error-report-'))
  try {
    const store = new CrashReportStore(path.join(dir, 'crash-reports.json'))

    const result = await recordRendererErrorReport(store, {
      boundaryId: 'b1',
      surface: 'app-root',
      errorName: `${'a'.repeat(119)}\u{1F600}tail`
    })

    expect(result.ok && result.report?.details.error_name).toBe('a'.repeat(119))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
