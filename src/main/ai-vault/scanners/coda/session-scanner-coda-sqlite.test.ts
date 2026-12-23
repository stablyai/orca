import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { writeCodaSqliteDatabase } from './session-scanner-coda-sqlite-fixture'
import { parseCodaSqliteSession } from './session-scanner-coda-sqlite'
import { withFullFirstUserPromptCaptureSync } from '../../prompts/session-scanner-first-user-prompt-capture'

const PLATFORM = 'win32' as NodeJS.Platform

// The preview window reads the last 12 rows; the opening prompt must come from an
// independent earliest-user read, not from that window (#first-prompt).
test('firstUserPrompt resolves outside the 12-row preview window and skips injected rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coda-scan-'))
  const dbPath = join(dir, 'coda.db')
  try {
    const filler = Array.from({ length: 14 }, (_, index) => ({
      role: 'assistant' as const,
      content: `filler ${index}`
    }))
    writeCodaSqliteDatabase(dbPath, [
      {
        id: 'ses_deep',
        title: 'kept title',
        messages: [
          { role: 'user', content: '<system-reminder>injected bootstrap</system-reminder>' },
          { role: 'user', content: 'the real opening prompt' },
          ...filler
        ]
      }
    ])
    const session = withFullFirstUserPromptCaptureSync(() =>
      parseCodaSqliteSession({ dbPath, sessionId: 'ses_deep', platform: PLATFORM })
    )
    expect(session?.firstUserPrompt).toBe('the real opening prompt')
    // Injected rows are excluded from the count even though they sit in the messages table.
    expect(session?.messageCount).toBe(1 + filler.length)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// A titleless session names itself from its opening prompt, even when that prompt
// only exists outside the preview window.
test('titleless session falls back to the earliest non-injected user prompt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coda-scan-'))
  const dbPath = join(dir, 'coda.db')
  try {
    const filler = Array.from({ length: 14 }, (_, index) => ({
      role: 'assistant' as const,
      content: `filler ${index}`
    }))
    writeCodaSqliteDatabase(dbPath, [
      {
        id: 'ses_titleless',
        title: null,
        messages: [
          { role: 'user', content: '[Scheduled task] nightly run' },
          { role: 'user', content: 'opening prompt for the title' },
          ...filler
        ]
      }
    ])
    const session = withFullFirstUserPromptCaptureSync(() =>
      parseCodaSqliteSession({
        dbPath,
        sessionId: 'ses_titleless',
        platform: PLATFORM
      })
    )
    expect(session?.firstUserPrompt).toBe('opening prompt for the title')
    expect(session?.title).toBe('opening prompt for the title')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
