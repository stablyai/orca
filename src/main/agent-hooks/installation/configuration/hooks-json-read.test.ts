import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readHooksJsonWithRaw } from './hooks-json-read'

const ABSENT = { raw: null, config: {} }
const dirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'hooks-json-read-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('reads a file a crash left holding only NUL bytes as absent, so the installer may replace it', () => {
  const path = join(tempDir(), 'hooks.json')
  writeFileSync(path, Buffer.alloc(1_867))
  expect(readHooksJsonWithRaw(path)).toEqual(ABSENT)
})

it('reads an empty or whitespace-only file as absent', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'empty.json'), '')
  writeFileSync(join(dir, 'spaces.json'), ' \r\n\t')
  expect(readHooksJsonWithRaw(join(dir, 'empty.json'))).toEqual(ABSENT)
  expect(readHooksJsonWithRaw(join(dir, 'spaces.json'))).toEqual(ABSENT)
})

it('still refuses what it cannot read and real content it cannot parse', () => {
  const dir = tempDir()
  mkdirSync(join(dir, 'directory.json'))
  writeFileSync(join(dir, 'truncated.json'), '{"hooks": [')
  writeFileSync(join(dir, 'half-written.json'), '{"hooks": {}}\0\0')
  writeFileSync(join(dir, 'user.json'), '{\n  "hooks": {\n    "Stop": []\n  }\n}\n')
  expect(readHooksJsonWithRaw(join(dir, 'directory.json'))).toEqual({ raw: null, config: null })
  expect(readHooksJsonWithRaw(join(dir, 'truncated.json'))).toEqual({
    raw: '{"hooks": [',
    config: null
  })
  expect(readHooksJsonWithRaw(join(dir, 'half-written.json')).config).toBeNull()
  expect(readHooksJsonWithRaw(join(dir, 'user.json'))).toEqual({
    raw: '{\n  "hooks": {\n    "Stop": []\n  }\n}\n',
    config: { hooks: { Stop: [] } }
  })
})
