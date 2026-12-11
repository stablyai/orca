// Draft fails-on-main test for B-031 (active-view-preference.ts).
// Drop-in location when opening the PR:
//   src/main/persistence/preferences/active-view-preference.unreadable.test.ts
// Baseline expectation: case 1 fails (unreadable baseline is replaced by the `terminal` fallback on flush).
// Patched expectation: all cases pass.
import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ActiveViewPreference, getActiveViewPreferenceFile } from './active-view-preference'

describe('ActiveViewPreference unreadable preservation', () => {
  let dir: string
  let dataFile: string

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function prepare(): string {
    dir = mkdtempSync(join(tmpdir(), 'orca-b031-'))
    dataFile = join(dir, 'data.json')
    const file = getActiveViewPreferenceFile(dataFile)
    writeFileSync(file, `${JSON.stringify({ activeView: 'settings' })}\n`)
    return file
  }

  it('keeps an unreadable baseline when this session never chose a view', () => {
    const file = prepare()
    chmodSync(file, 0o000)
    const preference = new ActiveViewPreference(dataFile, 'terminal')
    preference.flushOrThrow()
    chmodSync(file, 0o644)
    expect(JSON.parse(readFileSync(file, 'utf8')).activeView).toBe('settings')
  })

  it('still persists an explicit set() over an unreadable baseline', () => {
    const file = prepare()
    chmodSync(file, 0o000)
    const preference = new ActiveViewPreference(dataFile, 'terminal')
    preference.set('tasks')
    preference.flushOrThrow()
    chmodSync(file, 0o644)
    expect(JSON.parse(readFileSync(file, 'utf8')).activeView).toBe('tasks')
  })

  it('quit async flush settles without re-spinning on the vetoed baseline', async () => {
    const file = prepare()
    chmodSync(file, 0o000)
    const preference = new ActiveViewPreference(dataFile, 'terminal')
    await preference.flushAsync()
    chmodSync(file, 0o644)
    expect(JSON.parse(readFileSync(file, 'utf8')).activeView).toBe('settings')
  })

  it('writes the fallback on a genuinely absent file (ENOENT)', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-b031-'))
    dataFile = join(dir, 'data.json')
    const preference = new ActiveViewPreference(dataFile, 'terminal')
    preference.flushOrThrow()
    expect(JSON.parse(readFileSync(getActiveViewPreferenceFile(dataFile), 'utf8')).activeView).toBe(
      'terminal'
    )
  })

  it('keeps a readable parsed view and updates it on set()+flush', () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-b031-'))
    dataFile = join(dir, 'data.json')
    writeFileSync(
      getActiveViewPreferenceFile(dataFile),
      `${JSON.stringify({ activeView: 'plugins' })}\n`
    )
    const preference = new ActiveViewPreference(dataFile, 'terminal')
    expect(preference.get()).toBe('plugins')
    preference.set('skills')
    preference.flushOrThrow()
    expect(JSON.parse(readFileSync(getActiveViewPreferenceFile(dataFile), 'utf8')).activeView).toBe(
      'skills'
    )
  })
})
