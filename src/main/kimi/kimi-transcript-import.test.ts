import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearKimiSessionIndexCache,
  readKimiWorkDirBySessionId
} from '../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { KIMI_TRANSCRIPT_IMPORT } from './kimi-transcript-import'

// Work directories and the folder names Kimi Code 2.7.2 gave them, plus Kimi Web (`wm_*`).
const SESSIONS: { id: string; workDir: string; folder: string; unindexed?: boolean }[] = [
  {
    id: 'session_7bbd07e4-f28a-4b28-9f9c-59b197b4ff57',
    workDir: '/private/tmp/kimi47535/repo',
    folder: 'wd_repo_9b1d92600e40'
  },
  {
    id: 'session_f01ad39e-0c92-42b5-8596-04e7fa275938',
    workDir: '/private/tmp/kimi47535/项目',
    folder: 'wd_workspace_263184991e2e'
  },
  {
    id: 'session_5f323a60-7aec-4c1e-aa4f-bdfe17fdc702',
    workDir: '/home/ubuntu/文档/deepseek-harness/team',
    folder: 'wm_1f539776-ab07-42ca-8049-8465861e9227'
  },
  {
    id: 'session_9c4e72a1-1234-4abc-9def-0123456789ab',
    workDir: '/home/ubuntu/文档/deepseek-harness/team',
    folder: 'wm_99999999-ab07-42ca-8049-8465861e9227',
    unindexed: true
  }
]

let home = ''

beforeEach(async () => {
  home = join(await realpath(await mkdtemp(join(tmpdir(), 'orca-kimi-import-'))), '.kimi-code')
  for (const { id, folder } of SESSIONS) {
    const agent = join(home, 'sessions', folder, id, 'agents', 'main')
    await mkdir(agent, { recursive: true })
    await writeFile(
      join(home, 'sessions', folder, id, 'state.json'),
      '{"agents":{"main":{"type":"main"}}}'
    )
    await writeFile(join(agent, 'wire.jsonl'), '{}\n')
  }
  await writeFile(
    join(home, 'session_index.jsonl'),
    SESSIONS.filter((session) => !session.unindexed)
      .map(({ id, workDir }) => JSON.stringify({ sessionId: id, workDir }))
      .join('\n')
  )
})

afterEach(async () => {
  clearKimiSessionIndexCache()
  await rm(join(home, '..'), { recursive: true, force: true })
})

describe('KIMI_TRANSCRIPT_IMPORT', () => {
  it('finds a session in the folder Kimi names after its work directory', async () => {
    const store = join(home, 'sessions')
    const found = await Promise.all(
      [...SESSIONS.map(({ id }) => id), 'session_missing'].map((providerSessionId) =>
        KIMI_TRANSCRIPT_IMPORT.findTranscript({
          providerSessionId,
          store,
          launchEnv: {},
          workspaceCwd: '/elsewhere'
        })
      )
    )
    expect(found).toEqual([
      ...SESSIONS.map(({ id, folder }) => join(store, folder, id, 'agents', 'main', 'wire.jsonl')),
      null
    ])
  })

  it('drops deleted session tombstones when reading session_index.jsonl', async () => {
    const tombstoneId = 'session_251eb40c-51b0-42b4-99f1-a21bb796d345'
    const indexPath = join(home, 'session_index.jsonl')
    await writeFile(
      indexPath,
      [
        JSON.stringify({ sessionId: tombstoneId, workDir: '/tmp/team' }),
        JSON.stringify({ sessionId: tombstoneId, workDir: '/tmp/team', deleted: true }),
        JSON.stringify({ sessionId: SESSIONS[0].id, workDir: SESSIONS[0].workDir })
      ].join('\n')
    )
    clearKimiSessionIndexCache()
    const workDirs = await readKimiWorkDirBySessionId(indexPath)
    expect(workDirs.has(tombstoneId)).toBe(false)
    expect(workDirs.get(SESSIONS[0].id)).toBe(SESSIONS[0].workDir)
  })
})
