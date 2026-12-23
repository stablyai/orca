import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readAiVaultSessionTitlesFromFiles,
  type AiVaultSessionTitleCache,
  type CachedAiVaultSessionTitle
} from './session-title-file-reader'

const SESSION_ID = '9a4f8b21-3c6d-4e7a-8b10-1f2e3d4c5b6a'
let root: string | undefined

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
})

function cacheWith(entry: CachedAiVaultSessionTitle): AiVaultSessionTitleCache {
  const key = `${entry.agent}\0${entry.sessionId}`
  const entries = new Map([[key, entry]])
  return {
    get: (request) => entries.get(`${request.agent}\0${request.sessionId}`) ?? null,
    set: (title) => {
      entries.set(`${title.agent}\0${title.sessionId}`, title)
    }
  }
}

describe('session title fallback to warm cache on failed file read', () => {
  it('returns the warm classified History title when a Codex .jsonl.zst path cannot be read', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-codex-archive-title-'))
    const archivePath = join(
      root,
      '.codex',
      'sessions',
      '2026',
      '11',
      '25',
      `rollout-2026-11-25T17-29-46-${SESSION_ID}.jsonl.zst`
    )
    const warmTitle = {
      agent: 'codex' as const,
      sessionId: SESSION_ID,
      title: 'Warm History classified title',
      kind: 'fallback' as const
    }

    const result = await readAiVaultSessionTitlesFromFiles(
      [{ agent: 'codex', sessionId: SESSION_ID, transcriptPath: archivePath }],
      { cache: cacheWith(warmTitle) }
    )

    expect(result.titles).toEqual([warmTitle])
  })

  it('returns the cached title without transcriptPath when the path is not a regular file', async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-codex-archive-title-'))
    const nonFilePath = join(root, `rollout-2026-11-25T17-29-46-${SESSION_ID}.jsonl.zst`)
    await mkdir(nonFilePath)

    const result = await readAiVaultSessionTitlesFromFiles(
      [{ agent: 'codex', sessionId: SESSION_ID, transcriptPath: nonFilePath }],
      {
        cache: cacheWith({
          agent: 'codex',
          sessionId: SESSION_ID,
          title: 'Unclassified History title',
          transcriptPath: nonFilePath
        })
      }
    )

    expect(result.titles).toEqual([
      {
        agent: 'codex',
        sessionId: SESSION_ID,
        title: 'Unclassified History title'
      }
    ])
  })
})
