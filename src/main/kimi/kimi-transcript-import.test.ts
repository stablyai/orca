import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearKimiSessionIndexCache } from '../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { KIMI_TRANSCRIPT_IMPORT } from './kimi-transcript-import'

// Work directories and the folder names Kimi recorded for them. The web session lives under a
// `wm_` folder and records its absolute `sessionDir`; workDir-only lines exercise the derived
// `wd_` fallback.
const SESSIONS = [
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
    workDir: '/private/tmp/kimi47535/team',
    folder: 'wm_1f539776-ab07-42ca-8049-8465861e9227',
    recordsSessionDir: true
  }
]

let home = ''

async function writeSession(sessionDir: string): Promise<void> {
  const agent = join(sessionDir, 'agents', 'main')
  await mkdir(agent, { recursive: true })
  await writeFile(join(sessionDir, 'state.json'), '{"agents":{"main":{"type":"main"}}}')
  await writeFile(join(agent, 'wire.jsonl'), '{}\n')
}

function findTranscript(providerSessionId: string): Promise<string | null> {
  return KIMI_TRANSCRIPT_IMPORT.findTranscript({
    providerSessionId,
    store: join(home, 'sessions'),
    launchEnv: {},
    workspaceCwd: '/elsewhere'
  })
}

async function appendIndexEntry(entry: Record<string, string>): Promise<void> {
  await appendFile(join(home, 'session_index.jsonl'), `\n${JSON.stringify(entry)}`)
}

beforeEach(async () => {
  home = join(await realpath(await mkdtemp(join(tmpdir(), 'orca-kimi-import-'))), '.kimi-code')
  for (const { id, folder } of SESSIONS) {
    await writeSession(join(home, 'sessions', folder, id))
  }
  const indexLines = SESSIONS.map(({ id, workDir, folder, recordsSessionDir }) =>
    JSON.stringify({
      sessionId: id,
      workDir,
      ...(recordsSessionDir ? { sessionDir: join(home, 'sessions', folder, id) } : {})
    })
  )
  await writeFile(join(home, 'session_index.jsonl'), indexLines.join('\n'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  clearKimiSessionIndexCache()
  await rm(join(home, '..'), { recursive: true, force: true })
})

describe('KIMI_TRANSCRIPT_IMPORT', () => {
  it('finds a session in the workspace folder Kimi derived, or the sessionDir it recorded', async () => {
    const store = join(home, 'sessions')
    const found = await Promise.all(
      [...SESSIONS.map(({ id }) => id), 'session_missing'].map(findTranscript)
    )
    expect(found).toEqual([
      ...SESSIONS.map(({ id, folder }) => join(store, folder, id, 'agents', 'main', 'wire.jsonl')),
      null
    ])
  })

  it('re-roots an outside sessionDir inside the store, then falls back to the derived folder', async () => {
    const id = 'session_0c0fd2a4-6c39-4f7e-9a0b-2d8f1e5c7a31'
    const { workDir, folder } = SESSIONS[0]
    const outside = join(home, '..', 'elsewhere', 'wm_c2b7e0f1-5d4a-4e8b-9f36-7a1d0c9e2b58', id)
    await writeSession(join(home, 'sessions', folder, id))
    await writeSession(outside)
    await appendIndexEntry({ sessionId: id, workDir, sessionDir: outside })

    expect(await findTranscript(id)).toBe(
      join(home, 'sessions', folder, id, 'agents', 'main', 'wire.jsonl')
    )
  })

  it('resolves a sessionDir recorded under another store prefix to the store wm_ folder', async () => {
    const id = 'session_9e4a7c12-3b8d-4f05-a6e1-0d2c5b7f8a94'
    const folder = 'wm_4d81f6a0-7c2e-4b93-8e5d-1f0a3c6b9d27'
    // A symlinked or WSL-translated Kimi home records the same folder under a different prefix.
    const alias = join(home, '..', 'kimi-home-link')
    await writeSession(join(home, 'sessions', folder, id))
    await appendIndexEntry({
      sessionId: id,
      workDir: '/private/tmp/kimi47535/linked',
      sessionDir: join(alias, 'sessions', folder, id)
    })

    expect(await findTranscript(id)).toBe(
      join(home, 'sessions', folder, id, 'agents', 'main', 'wire.jsonl')
    )
  })

  it('falls back to the KIMI_CODE_HOME home Session History lists from', () => {
    const overrideHome = join(tmpdir(), 'custom-kimi-home')
    const accountHome = join(tmpdir(), 'managed-kimi-account')
    vi.stubEnv('KIMI_CODE_HOME', overrideHome)
    const variable = 'KIMI_CODE_HOME'
    expect(
      KIMI_TRANSCRIPT_IMPORT.accountHomeCandidates({
        settings: {},
        selectedAccountHome: { variable, path: accountHome }
      })
    ).toEqual([
      { variable, path: accountHome },
      { variable, path: overrideHome }
    ])
  })

  it('falls back to ~/.kimi-code when KIMI_CODE_HOME is unset and deduplicates', () => {
    const defaultHome = join(homedir(), '.kimi-code')
    const accountHome = join(tmpdir(), 'managed-kimi-account')
    vi.stubEnv('KIMI_CODE_HOME', '')
    const variable = 'KIMI_CODE_HOME'
    expect(
      KIMI_TRANSCRIPT_IMPORT.accountHomeCandidates({
        settings: {},
        selectedAccountHome: { variable, path: accountHome }
      })
    ).toEqual([
      { variable, path: accountHome },
      { variable, path: defaultHome }
    ])
    expect(
      KIMI_TRANSCRIPT_IMPORT.accountHomeCandidates({
        settings: {},
        selectedAccountHome: { variable, path: defaultHome }
      })
    ).toEqual([{ variable, path: defaultHome }])
  })
})
