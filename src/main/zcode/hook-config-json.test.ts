import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readZCodeConfigSource } from './hook-config-json'

it('reads a config file a crash left blank as an empty one, so install still edits it', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'zcode-config-')), 'setting.json')
  try {
    writeFileSync(path, Buffer.alloc(64))
    expect(readZCodeConfigSource(path)).toEqual({ text: '', config: {} })
  } finally {
    rmSync(join(path, '..'), { recursive: true, force: true })
  }
})
