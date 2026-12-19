import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeHookService } from './hook-service'
import { hooksRegisteredIn } from './hooks/windows-hook-files'

// The startup exe restore asks getStatus per settings file, then hooksRegisteredIn.
describe('Claude hook registration from real settings files', () => {
  let profile: string

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'orca-claude-registration-'))
  })
  afterEach(() => {
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      // A locked temp folder must not fail the assertion that already ran.
    }
  })

  it('reads an unparsable settings file as unknown', () => {
    writeFileSync(join(profile, 'settings.json'), '{ not json')

    expect(hooksRegisteredIn([claudeHookService.getStatus({ configDir: profile })])).toBeNull()
  })

  it('reads a settings file without Orca hooks as not registered', () => {
    writeFileSync(join(profile, 'settings.json'), '{}')

    expect(hooksRegisteredIn([claudeHookService.getStatus({ configDir: profile })])).toBe(false)
  })
})
