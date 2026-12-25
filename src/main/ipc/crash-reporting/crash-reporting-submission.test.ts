import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { CrashReportStore } from '../../crash-reporting/reports/crash-report-store'
import { submitCrashReport } from './crash-reporting-submission'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0' } }))
let feedback: string
vi.mock('../feedback/feedback', () => ({
  submitFeedback: async (args: { feedback: string }) => {
    feedback = args.feedback
    return { ok: true }
  }
}))

it('distinguishes an unavailable requested record from a report sent without an ID', async () => {
  const store = new CrashReportStore(path.join(tmpdir(), randomUUID()))
  const args = { includeDiagnosticLogs: false, githubLogin: null, githubEmail: null }
  await submitCrashReport(store, args)
  expect(feedback).toContain('- report_source: help_menu')

  await submitCrashReport(store, { ...args, reportId: 'missing-record' })
  expect(feedback).toContain('Reason: no captured crash report')
  expect(feedback).toContain(
    '- captured_crash_report: false\n- report_source: requested_report_unavailable'
  )
  expect(feedback).not.toContain('missing-record')
})
