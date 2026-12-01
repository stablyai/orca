import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveHooksJsonWritePath } from '../../../agent-hooks/installation/configuration/hook-config-write-path'
import { HooksJsonChangedError, assertHooksJsonGeneration } from './codex-real-home-hooks-json'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('treats a crash-blank hooks.json as the absent generation Orca read, not as a concurrent save', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-real-home-hooks-'))
  dirs.push(dir)
  const path = join(dir, 'hooks.json')
  writeFileSync(path, Buffer.alloc(1_867))
  const writePath = resolveHooksJsonWritePath(path)
  expect(() => assertHooksJsonGeneration(path, writePath, null)).not.toThrow()
  writeFileSync(path, '{\n  "hooks": {}\n}\n')
  expect(() => assertHooksJsonGeneration(path, writePath, null)).toThrow(HooksJsonChangedError)
})
