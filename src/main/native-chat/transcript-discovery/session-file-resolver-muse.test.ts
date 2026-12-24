import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveSessionFilePath } from '../session-file-resolver'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Muse session file resolution', () => {
  it('resolves a session by its date-sharded directory id, never a subagent log', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-muse-resolve-'))
    tempDirs.push(root)
    const parentId = '01a1afb3-c489-7951-90e1-4e071e67c6b7'
    const childId = 'f83b7f66-004d-4d7e-8e6e-6cd22e579579'
    const sessionDir = join(root, '2026', '11', '05', parentId)
    mkdirSync(join(sessionDir, 'subagent', childId), { recursive: true })
    writeFileSync(join(sessionDir, 'session.jsonl'), '{}\n')
    writeFileSync(join(sessionDir, 'subagent', childId, 'session.jsonl'), '{}\n')

    await expect(resolveSessionFilePath('muse', parentId, { museSessionsDir: root })).resolves.toBe(
      join(sessionDir, 'session.jsonl')
    )
    await expect(
      resolveSessionFilePath('muse', childId, { museSessionsDir: root })
    ).resolves.toBeNull()
  })
})
