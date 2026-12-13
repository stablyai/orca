import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearKimiSessionIndexCache } from '../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { KIMI_TRANSCRIPT_IMPORT } from './kimi-transcript-import'

// Disk folders and the index records Kimi writes for them: CLI sessions live under
// `wd_<slug>_<path hash>`, Kimi Web sessions under `wm_<uuid>`.
const SESSIONS = [
  {
    id: 'session_7bbd07e4-f28a-4b28-9f9c-59b197b4ff57',
    folder: 'wd_repo_9b1d92600e40',
    index: {
      sessionId: 'session_7bbd07e4-f28a-4b28-9f9c-59b197b4ff57',
      workDir: '/private/tmp/kimi47535/repo'
    }
  },
  {
    id: 'session_f01ad39e-0c92-42b5-8596-04e7fa275938',
    folder: 'wd_workspace_263184991e2e',
    index: {
      sessionId: 'session_f01ad39e-0c92-42b5-8596-04e7fa275938',
      workDir: '/private/tmp/kimi47535/项目'
    }
  },
  {
    id: 'session_5f323a60-7aec-4c1e-aa4f-bdfe17fdc702',
    folder: 'wm_1f539776-ab07-42ca-8049-8465861e9227',
    index: {
      sessionId: 'session_5f323a60-7aec-4c1e-aa4f-bdfe17fdc702',
      workDir: '/home/ubuntu/文档/deepseek-harness/team',
      sessionDir: 'wm_1f539776-ab07-42ca-8049-8465861e9227'
    }
  },
  {
    id: 'session_9c2e1d40-4c1e-4aa4-8bdf-17fdc7029c2e',
    folder: 'wm_9c2e1d40-aaaa-4bbb-8ccc-dddddddddddd',
    index: {
      sessionId: 'session_9c2e1d40-4c1e-4aa4-8bdf-17fdc7029c2e',
      sessionDir: 'wm_9c2e1d40-aaaa-4bbb-8ccc-dddddddddddd'
    }
  }
]

// A tombstoned session keeps its create line in the index, but its folder is gone from disk.
const DELETED_SESSION_ID = 'session_251eb40c-51b0-42b4-99f1-a21bb796d345'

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
  const indexLines = [
    ...SESSIONS.map(({ index }) => JSON.stringify(index)),
    JSON.stringify({ sessionId: DELETED_SESSION_ID, workDir: '/private/tmp/kimi47535/gone' }),
    JSON.stringify({ sessionId: DELETED_SESSION_ID, deleted: true })
  ]
  await writeFile(join(home, 'session_index.jsonl'), indexLines.join('\n'))
})

afterEach(async () => {
  clearKimiSessionIndexCache()
  await rm(join(home, '..'), { recursive: true, force: true })
})

describe('KIMI_TRANSCRIPT_IMPORT', () => {
  it('finds sessions in the folders Kimi records for them', async () => {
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

  it('ignores a deleted session instead of probing its vanished folder', async () => {
    const store = join(home, 'sessions')
    expect(
      await KIMI_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId: DELETED_SESSION_ID,
        store,
        launchEnv: {},
        workspaceCwd: '/elsewhere'
      })
    ).toBeNull()
  })
})
