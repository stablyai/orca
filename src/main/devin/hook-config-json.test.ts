import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readDevinHooksConfig, readDevinHooksSource } from './hook-config-json'

it('reads a config.json a crash left holding only NUL bytes as absent', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'devin-config-')), 'config.json')
  try {
    writeFileSync(path, Buffer.alloc(1_866))
    expect(readDevinHooksConfig(path)).toEqual({})
    expect(readDevinHooksSource(path)).toEqual({ text: null, config: {} })
    // Real content Orca cannot parse stays refused.
    writeFileSync(path, '{ "hooks": [')
    expect(readDevinHooksConfig(path)).toBeNull()
    expect(readDevinHooksSource(path)).toBeNull()
  } finally {
    rmSync(join(path, '..'), { recursive: true, force: true })
  }
})
