import { describe, expect, it } from 'vitest'
import type { BrowserCookieImportSummary } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserCookieImportSummaryNotes,
  type BrowserCookieImportExecution
} from './browser-cookie-import-toast'

const BASE_SUMMARY: BrowserCookieImportSummary = {
  totalCookies: 23,
  importedCookies: 23,
  skippedCookies: 0,
  domains: ['github.com']
}

function locationNoteFor(execution: BrowserCookieImportExecution): string | null {
  return browserCookieImportSummaryNotes(BASE_SUMMARY, execution).locationNote
}

describe('browserCookieImportSummaryNotes locationNote', () => {
  it('omits the location note for local imports', () => {
    expect(
      locationNoteFor({
        executionHostId: 'local',
        executionHostLabel: 'Local Mac',
        executionMachine: 'client',
        executionRemoteEnvironment: false
      })
    ).toBeNull()
  })

  it('uses concise host-scoped copy for client-hosted, server-hosted, and SSH imports', () => {
    expect(
      locationNoteFor({
        executionHostId: 'runtime:env-1',
        executionHostLabel: 'm4-air',
        executionMachine: 'client',
        executionRemoteEnvironment: true
      })
    ).toBe('Saved on this device for m4-air.')

    expect(
      locationNoteFor({
        executionHostId: 'runtime:env-1',
        executionHostLabel: 'm4-air',
        executionMachine: 'remote',
        executionRemoteEnvironment: true
      })
    ).toBe('Read and saved on m4-air.')

    expect(
      locationNoteFor({
        executionHostId: 'ssh:prod-box',
        executionHostLabel: 'prod-box',
        executionMachine: 'client',
        executionRemoteEnvironment: true
      })
    ).toBe('Saved for prod-box.')
  })
})
