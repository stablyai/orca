import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readMuseSettingsSource } from './hook-config-json'

it('reads a settings.json a crash left holding only NUL bytes as absent', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'muse-settings-')), 'settings.json')
  try {
    writeFileSync(path, Buffer.alloc(128))
    expect(readMuseSettingsSource(path)).toEqual({ text: null, config: {} })
  } finally {
    rmSync(join(path, '..'), { recursive: true, force: true })
  }
})
