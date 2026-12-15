import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  aiVaultSessionLogFilePath,
  kiroV3TranscriptPathForManifest
} from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { kiroHomeFromSessionFilePath } from '../../../../shared/ai-vault/resume/ai-vault-resume-path'
import { buildAiVaultLocalResumeStartup } from '../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { createAiVaultScopeCwdMatcher } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { SessionSearchDirectoryListings } from '../../../ai-vault-search/discovery/session-search-directory-listings'
import {
  discoverSessionSearchCandidates,
  sessionSearchRootListings
} from '../../../ai-vault-search/discovery/session-search-scan-roots'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { runSessionSearchPass } from '../../../ai-vault-search/indexing/session-search-pass'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import { openSessionSearchDatabase } from '../../../ai-vault-search/storage/session-search-schema'
import { SessionSearchStore } from '../../../ai-vault-search/storage/session-search-store'
import Database from '../../../sqlite/sync-database'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { SessionParseCacheDatabase } from '../../parse-cache/session-parse-cache-database'
import { AI_VAULT_SCOPE_CWD_SOURCES } from '../../scope/session-scope-cwd'
import { scanAiVaultSessions } from '../../session-scanner'
import type { FileWithMtime } from '../../session-scanner-types'
import {
  assertLegacyAiVaultResumeAllowed,
  assertLegacyAiVaultResumeCommandAllowed,
  findResumeOwnership,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../structured-sessions/structured-session-ownership'
import { installOwnership } from '../../structured-sessions/structured-session-ownership.test-support'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import { MAX_SESSION_TRANSCRIPT_RECORD_BYTES } from '../../transcripts/session-transcript-record-budget'
import { KIRO_AGENT_SOURCE } from './session-scanner-kiro-sources'
import { parseKiroSessionFile } from './session-scanner-kiro-parser'
import {
  isKiroV3SessionManifestPath,
  kiroV3SessionDirectoryPredicate,
  parseKiroV3SessionFile
} from './session-scanner-kiro-v3-parser'

const V2_SESSION_ID = '0b5e1c2a-3d4f-4a5b-8c6d-7e8f9a0b1c2d'
const V3_SESSION_ID = 'sess_dc17e658-cf15-4822-80df-0f356f21879a'
const DECOY_SESSION_ID = 'sess_00000000-0000-4000-8000-000000000000'

const V3_MANIFEST = {
  schemaVersion: '1',
  id: V3_SESSION_ID,
  title: 'Fix Windows Kiro History',
  agentMode: 'work',
  workspacePaths: ['C:\\Users\\Ada\\My Project'],
  createdAt: '2026-10-02T16:04:12.112Z',
  lastModifiedAt: '2026-10-02T16:04:35.400Z',
  modelId: 'claude-opus-5.5'
}

const V3_MESSAGES = [
  { id: 'm1', timestamp: '2026-10-02T16:04:12.200Z', payload: { type: 'session_start' } },
  {
    id: 'm2',
    timestamp: '2026-10-02T16:04:12.300Z',
    payload: { type: 'user', content: 'Check the needle_kiro_v3_token output', images: [] }
  },
  {
    id: 'm3',
    timestamp: '2026-10-02T16:04:13.000Z',
    payload: { type: 'assistant', operationType: 'Reasoning', content: 'hidden thinking' }
  },
  {
    id: 'm4',
    timestamp: '2026-10-02T16:04:14.000Z',
    payload: { type: 'tool_call', executionId: 'e1' }
  },
  {
    id: 'm5',
    timestamp: '2026-10-02T16:04:30.000Z',
    payload: { type: 'assistant', operationType: 'Say', content: 'Verified on Windows.' }
  },
  {
    id: 'm6',
    timestamp: '2026-10-02T16:04:31.000Z',
    payload: { type: 'assistant', operationType: 'Summary', content: 'compacted summary' }
  }
]

let tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  setStructuredAgentSessionHost(null)
  resetTranscriptConsumersForTests()
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
  tempDirs = []
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const fileAt = (path: string, iso = '2026-10-02T16:04:35.400Z'): FileWithMtime => {
  const mtimeMs = Date.parse(iso)
  return { path, mtimeMs, modifiedAt: new Date(mtimeMs).toISOString() }
}

async function writeV3Session(
  sessionsDir: string,
  options: {
    hash?: string
    sessionId?: string
    manifest?: Record<string, unknown> | string
    messages?: Record<string, unknown>[] | string | null
  } = {}
): Promise<string> {
  const sessionDir = join(
    sessionsDir,
    options.hash ?? '5fab923ac92fb45c',
    options.sessionId ?? V3_SESSION_ID
  )
  await mkdir(sessionDir, { recursive: true })
  const manifestPath = join(sessionDir, 'session.json')
  await writeFile(
    manifestPath,
    typeof options.manifest === 'string'
      ? options.manifest
      : JSON.stringify(options.manifest ?? V3_MANIFEST)
  )
  const messages = options.messages === undefined ? V3_MESSAGES : options.messages
  if (typeof messages === 'string') {
    await writeFile(join(sessionDir, 'messages.jsonl'), messages)
  } else if (messages !== null) {
    await writeJsonlFile(join(sessionDir, 'messages.jsonl'), messages)
  }
  return manifestPath
}

async function writeV2Session(cliDir: string, title = 'Kiro V2 title'): Promise<string> {
  await mkdir(join(cliDir, V2_SESSION_ID, 'tasks'), { recursive: true })
  const metadataPath = join(cliDir, `${V2_SESSION_ID}.json`)
  await writeFile(
    metadataPath,
    JSON.stringify({
      session_id: V2_SESSION_ID,
      cwd: '/tmp/kiro-v2',
      created_at: '2026-05-01T10:13:00.000Z',
      updated_at: '2026-05-01T10:13:02.000Z',
      title,
      session_state: { rts_model_state: { model_info: { model_id: 'kiro-v2-model' } } }
    })
  )
  await writeJsonlFile(join(cliDir, `${V2_SESSION_ID}.jsonl`), [
    {
      version: 'v1',
      kind: 'Prompt',
      data: { content: [{ kind: 'text', data: 'V2 prompt' }], meta: { timestamp: 1777630381 } }
    },
    {
      version: 'v1',
      kind: 'AssistantMessage',
      data: { content: [{ kind: 'text', data: 'V2 reply' }] }
    }
  ])
  return metadataPath
}

describe('Kiro CLI V2 untitled sessions', () => {
  it('falls back to the first user Prompt text when metadata has no title', async () => {
    const metadataPath = await writeV2Session(await makeTempDir('orca-kiro-v2-untitled-'), '   ')
    const session = await parseKiroSessionFile(fileAt(metadataPath), 'darwin')

    expect(session?.title).toBe('V2 prompt')
  })

  it('reparses Kiro rows cached with the generated title once', async () => {
    const root = await makeTempDir('orca-kiro-v2-title-repair-')
    const session = await parseKiroSessionFile(fileAt(await writeV2Session(root, '')), 'darwin')
    if (!session) {
      throw new Error('expected a parsed Kiro session')
    }
    const generated = { ...session, title: `Kiro ${V2_SESSION_ID.slice(0, 8)}` }
    const cachePath = join(root, 'parse-cache.sqlite')
    const cache = new SessionParseCacheDatabase(cachePath)
    cache.write(
      [
        ['/generated.json', { mtimeMs: 1, sizeBytes: 1, platform: 'darwin', session: generated }],
        ['/prompt.json', { mtimeMs: 1, sizeBytes: 1, platform: 'darwin', session }],
        [
          '/claude.jsonl',
          {
            mtimeMs: 1,
            sizeBytes: 1,
            platform: 'darwin',
            session: { ...generated, agent: 'claude' }
          }
        ]
      ],
      1
    )
    cache.close()
    const raw = new Database(cachePath)
    raw.prepare("DELETE FROM meta WHERE key = 'kiro_cli_prompt_title_rows_version'").run()
    raw.close()

    const repaired = new SessionParseCacheDatabase(cachePath)
    try {
      expect(repaired.read('/generated.json')).toBeUndefined()
      expect(repaired.read('/prompt.json')?.session?.title).toBe('V2 prompt')
      expect(repaired.read('/claude.jsonl')).toBeDefined()
    } finally {
      repaired.close()
    }
  })

  it('rereads Kiro search rows titled with the generated title once', async () => {
    const path = join(await makeTempDir('orca-kiro-search-title-repair-'), 'search.sqlite')
    let db = openSessionSearchDatabase(path)
    try {
      const session = db.prepare(
        'INSERT INTO sessions(agent, session_id, file_path, title, resume_command) VALUES (?, ?, ?, ?, ?)'
      )
      const file = db.prepare(
        'INSERT INTO files(path, byte_offset, mtime_ms, session_row_id) VALUES (?, 100, 1, ?)'
      )
      for (const [agent, source, title] of [
        ['kiro', '/kiro/generated.json', 'Kiro 0b5e1c2a'],
        ['kiro', '/kiro/prompt.json', 'V2 prompt'],
        ['claude', '/claude/generated.jsonl', 'Kiro 0b5e1c2a']
      ]) {
        file.run(source, session.run(agent, source, source, title, 'resume').lastInsertRowid)
      }
      db.prepare("DELETE FROM meta WHERE key = 'kiro_cli_prompt_title_files_version'").run()
      db.close()
      db = openSessionSearchDatabase(path)
      expect(db.prepare('SELECT path, byte_offset FROM files ORDER BY path').all()).toEqual([
        { path: '/claude/generated.jsonl', byte_offset: 100 },
        { path: '/kiro/generated.json', byte_offset: -1 },
        { path: '/kiro/prompt.json', byte_offset: 100 }
      ])
      db.prepare('UPDATE files SET byte_offset = 200').run()
      db.close()
      db = openSessionSearchDatabase(path)
      expect(db.prepare('SELECT DISTINCT byte_offset FROM files').all()).toEqual([
        { byte_offset: 200 }
      ])
    } finally {
      db.close()
    }
  })
})

describe('parseKiroV3SessionFile', () => {
  it('parses manifest, user/Say turns, Windows resume command, and skips Reasoning/Summary', async () => {
    const root = await makeTempDir('orca-kiro-v3-')
    const manifestPath = await writeV3Session(root)
    const session = await parseKiroV3SessionFile(fileAt(manifestPath), 'win32')

    expect(session).toMatchObject({
      agent: 'kiro',
      sessionId: V3_SESSION_ID,
      title: 'Fix Windows Kiro History',
      cwd: 'C:\\Users\\Ada\\My Project',
      model: 'claude-opus-5.5',
      messageCount: 2,
      createdAt: '2026-10-02T16:04:12.112Z',
      updatedAt: '2026-10-02T16:04:35.400Z',
      previewMessages: [
        {
          role: 'user',
          text: 'Check the needle_kiro_v3_token output',
          timestamp: '2026-10-02T16:04:12.300Z'
        },
        {
          role: 'assistant',
          text: 'Verified on Windows.',
          timestamp: '2026-10-02T16:04:30.000Z'
        }
      ]
    })
    expect(session?.resumeCommand).toBe(
      `cmd /d /s /c "cd /d ""C:\\Users\\Ada\\My Project"" && kiro-cli chat --tui --resume-id ""${V3_SESSION_ID}"""`
    )
  })

  it('ignores malicious manifest id and falls back to first non-empty user turn for title', async () => {
    const root = await makeTempDir('orca-kiro-v3-sec-')
    const manifestPath = await writeV3Session(root, {
      manifest: { ...V3_MANIFEST, id: "sess_x'; rm -rf ~; '", title: '' },
      messages: [
        { timestamp: '2026-10-02T16:04:12.000Z', payload: { type: 'user', content: '' } },
        {
          timestamp: '2026-10-02T16:04:13.000Z',
          payload: { type: 'user', content: [{ type: 'text', text: 'Second turn title' }] }
        },
        {
          timestamp: '2026-10-02T16:04:14.000Z',
          payload: {
            type: 'assistant',
            operationType: 'Say',
            content: [{ type: 'text', text: 'Array block reply' }]
          }
        }
      ]
    })
    const session = await parseKiroV3SessionFile(fileAt(manifestPath), 'darwin')

    expect(session?.sessionId).toBe(V3_SESSION_ID)
    expect(session?.title).toBe('Second turn title')
    expect(session?.resumeCommand).toContain(`--resume-id '${V3_SESSION_ID}'`)
    expect(session?.previewMessages.at(-1)?.text).toBe('Array block reply')
  })

  it('handles corrupt/0-byte/subagent manifests, missing/malformed/oversized transcripts, and read errors', async () => {
    const root = await makeTempDir('orca-kiro-v3-edge-')

    // 0-byte and malformed manifests return null gracefully.
    const emptyManifest = await writeV3Session(root, { hash: 'h1', manifest: '' })
    await expect(parseKiroV3SessionFile(fileAt(emptyManifest), 'darwin')).resolves.toBeNull()

    const badManifest = await writeV3Session(root, { hash: 'h2', manifest: '{broken' })
    await expect(parseKiroV3SessionFile(fileAt(badManifest), 'darwin')).resolves.toBeNull()

    // Subagent child sessions are excluded.
    const childManifest = await writeV3Session(root, {
      hash: 'h3',
      manifest: { ...V3_MANIFEST, parentSessionId: 'sess_parent' }
    })
    await expect(parseKiroV3SessionFile(fileAt(childManifest), 'darwin')).resolves.toBeNull()

    // Missing messages.jsonl is a valid empty session.
    const noTranscript = await writeV3Session(root, { hash: 'h4', messages: null })
    const emptySession = await parseKiroV3SessionFile(fileAt(noTranscript), 'darwin')
    expect(emptySession).toMatchObject({ sessionId: V3_SESSION_ID, messageCount: 0 })

    // Malformed lines, oversized line, and complete trailing line without newline.
    const oversizedLine = JSON.stringify({
      timestamp: '2026-10-02T16:04:15.000Z',
      payload: { type: 'user', content: 'x'.repeat(MAX_SESSION_TRANSCRIPT_RECORD_BYTES + 128) }
    })
    const validTrailing = JSON.stringify({
      timestamp: '2026-10-02T16:04:16.000Z',
      payload: { type: 'user', content: 'survived huge record' }
    })
    const messyManifest = await writeV3Session(root, {
      hash: 'h5',
      messages: `{corrupt\n${oversizedLine}\n${validTrailing}`
    })
    const skipped: unknown[] = []
    const messySession = await parseKiroV3SessionFile(
      fileAt(messyManifest),
      'darwin',
      undefined,
      (records) => skipped.push(...records)
    )
    expect(skipped).toHaveLength(1)
    expect(messySession?.messageCount).toBe(1)
    expect(messySession?.previewMessages[0]?.text).toBe('survived huge record')

    // Unreadable manifest or transcript propagates instead of caching partial/missing rows.
    const dirManifest = await writeV3Session(root, { hash: 'h6', messages: null })
    await mkdir(join(dirname(dirManifest), 'messages.jsonl'))
    await expect(parseKiroV3SessionFile(fileAt(dirManifest), 'darwin')).rejects.toThrow()
    await rm(dirManifest)
    await mkdir(dirManifest)
    await expect(parseKiroV3SessionFile(fileAt(dirManifest), 'darwin')).rejects.toThrow()
  })
})

describe('Kiro V3 paths, scope cwd, and KIRO_HOME discovery', () => {
  it.each([
    `C:\\Users\\Ada\\.kiro\\sessions\\5fab923ac92fb45c\\${V3_SESSION_ID}\\session.json`,
    `\\\\wsl.localhost\\Ubuntu\\home\\ada\\.kiro\\sessions\\h\\${V3_SESSION_ID}\\session.json`,
    `C:/Users/Ada/.kiro/sessions/5fab923ac92fb45c/${V3_SESSION_ID}/session.json`,
    `/home/김철수/.kiro/sessions/5fab923ac92fb45c/${V3_SESSION_ID}/session.json`
  ])(
    'matches valid V3 path %s and derives messages.jsonl preserving separators',
    (manifestPath) => {
      expect(isKiroV3SessionManifestPath(manifestPath)).toBe(true)
      const expectedLog = manifestPath.replace(/session\.json$/, 'messages.jsonl')
      expect(kiroV3TranscriptPathForManifest(manifestPath)).toBe(expectedLog)
      expect(aiVaultSessionLogFilePath({ agent: 'kiro', filePath: manifestPath })).toBe(expectedLog)
    }
  )

  it('rejects non-sess_ dirs, traversal, cli/UUID/dot dirs, and preserves V2 log path', () => {
    expect(isKiroV3SessionManifestPath('/h/sess_not-a-uuid/session.json')).toBe(false)
    expect(isKiroV3SessionManifestPath('/h/../session.json')).toBe(false)
    expect(isKiroV3SessionManifestPath(`/h/${V3_SESSION_ID}/messages.jsonl`)).toBe(false)
    expect(
      aiVaultSessionLogFilePath({
        agent: 'kiro',
        filePath: `/home/u/.kiro/sessions/cli/${V2_SESSION_ID}.json`
      })
    ).toBe(`/home/u/.kiro/sessions/cli/${V2_SESSION_ID}.jsonl`)

    expect(kiroV3SessionDirectoryPredicate('5fab923ac92fb45c', 0)).toBe(true)
    expect(kiroV3SessionDirectoryPredicate('cli', 0)).toBe(false)
    expect(kiroV3SessionDirectoryPredicate('CLI', 0)).toBe(false)
    expect(kiroV3SessionDirectoryPredicate('.index', 0)).toBe(false)
    expect(kiroV3SessionDirectoryPredicate(V2_SESSION_ID, 0)).toBe(false)
    expect(kiroV3SessionDirectoryPredicate(V3_SESSION_ID, 1)).toBe(true)
    expect(kiroV3SessionDirectoryPredicate('other', 1)).toBe(false)
    expect(kiroV3SessionDirectoryPredicate('tasks', 2)).toBe(false)
  })

  it('resolves Windows workspacePaths for scope matching across drive casing and slashes', async () => {
    const root = await makeTempDir('orca-kiro-v3-scope-')
    const manifestPath = await writeV3Session(root)
    const source = AI_VAULT_SCOPE_CWD_SOURCES.kiro
    const read =
      source.kind === 'read'
        ? await source.readCwd({ agent: 'kiro', file: fileAt(manifestPath), codexHome: null })
        : null

    expect(read).toEqual({ cwd: 'C:\\Users\\Ada\\My Project' })
    const inScope = createAiVaultScopeCwdMatcher(['c:/users/ada/my project'])
    expect(inScope(read?.cwd)).toBe(true)
  })

  it('scans both $KIRO_HOME/sessions and ~/.kiro/sessions without duplicates', () => {
    const customHome = join(tmpdir(), 'orca-custom-kiro-home')
    vi.stubEnv('KIRO_HOME', customHome)
    expect(KIRO_AGENT_SOURCE.rootDirs({}, ['/wsl/home/ada'])).toEqual([
      join(customHome, 'sessions', 'cli'),
      join('/wsl/home/ada', '.kiro', 'sessions', 'cli'),
      join(customHome, 'sessions'),
      join(homedir(), '.kiro', 'sessions'),
      join('/wsl/home/ada', '.kiro', 'sessions')
    ])

    vi.stubEnv('KIRO_HOME', join(homedir(), '.kiro'))
    expect(KIRO_AGENT_SOURCE.rootDirs({}, [])).toEqual([
      join(homedir(), '.kiro', 'sessions', 'cli'),
      join(homedir(), '.kiro', 'sessions')
    ])
  })
})

describe('Kiro V3 end-to-end discovery, search indexing, dedup, and native chat ownership', () => {
  it('lists V2+V3 once, skips decoys/symlinks, indexes for search, and links native chat ownership', async () => {
    const root = await makeTempDir('orca-kiro-v3-e2e-')
    const sessionsDir = join(root, 'kiro-home', 'sessions')
    const cliDir = join(sessionsDir, 'cli')
    const roots = {
      ...isolatedScanRoots(root),
      kiroSessionsDir: cliDir,
      kiroV3SessionsDir: sessionsDir
    }
    await writeV2Session(cliDir)
    const manifestPath = await writeV3Session(sessionsDir)
    // Decoys in skipped directories + symlinked session dir must never appear.
    await writeV3Session(join(sessionsDir, '.cache'), { sessionId: DECOY_SESSION_ID })
    await writeV3Session(join(sessionsDir, V2_SESSION_ID), { sessionId: DECOY_SESSION_ID })
    await writeV3Session(join(sessionsDir, '5fab923ac92fb45c', '.index'), {
      sessionId: DECOY_SESSION_ID
    })
    const externalDir = join(root, 'outside-sess')
    await mkdir(externalDir, { recursive: true })
    await writeFile(join(externalDir, 'session.json'), JSON.stringify(V3_MANIFEST))
    await symlink(
      externalDir,
      join(sessionsDir, '5fab923ac92fb45c', DECOY_SESSION_ID),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    // Duplicate copy of same V3 sessionId in another hash dir deduplicates to the fresher copy.
    await writeV3Session(sessionsDir, {
      hash: 'olderhash0000000',
      manifest: { ...V3_MANIFEST, title: 'Stale Copy', lastModifiedAt: '2026-10-01T00:00:00.000Z' },
      messages: []
    })

    const scan = await scanAiVaultSessions({ ...roots, platform: 'win32', limit: 20 })
    expect(scan.issues).toEqual([])
    const kiroRows = scan.sessions.filter((s) => s.agent === 'kiro')
    expect(kiroRows.map((s) => s.sessionId).sort()).toEqual([V2_SESSION_ID, V3_SESSION_ID].sort())
    const v3Row = kiroRows.find((s) => s.sessionId === V3_SESSION_ID)
    expect(v3Row?.title).toBe('Fix Windows Kiro History')
    expect(v3Row?.filePath).toBe(manifestPath)

    // Search root attribution + full-text indexing.
    const { discoveries } = await discoverSessionSearchCandidates(roots, {
      limitPerAgent: Number.POSITIVE_INFINITY
    })
    const byRoot = Object.fromEntries(
      sessionSearchRootListings(roots, discoveries).map((r) => [r.root, r.files])
    )
    expect(byRoot[cliDir]).toBe(1)
    expect(byRoot[sessionsDir]).toBe(2)

    const dbPath = join(root, 'search.sqlite')
    const store = new SessionSearchStore(dbPath)
    try {
      registerSessionSearchIndexConsumer(store)
      await runSessionSearchPass({
        store,
        roots,
        full: true,
        recentPerAgent: Number.POSITIVE_INFINITY,
        listings: new SessionSearchDirectoryListings()
      })
      expect(store.stateCounts().sessionsByAgent.kiro).toBeGreaterThanOrEqual(2)
      const indexedV3 = store.files().find((row) => row.path === manifestPath)
      expect(indexedV3?.state).toBe('current')
      const searchResult = new SessionSearchEngine(store.connection).search({
        query: 'needle_kiro_v3_token',
        filters: { agents: ['kiro'] }
      })
      expect(searchResult.hits).toEqual([
        expect.objectContaining({
          agent: 'kiro',
          sessionId: V3_SESSION_ID,
          filePath: manifestPath
        })
      ])
    } finally {
      store.close()
    }

    // Native Chat ownership links the V3 row for reopen and guards legacy terminal resume even without sessionId.
    installOwnership({
      handle: { transport: 'acp', agent: 'kiro', nativeId: V3_SESSION_ID },
      providerSessionId: V3_SESSION_ID
    })
    const projected = projectStructuredAiVaultSessions(scan, OPENS_EVERY_STRUCTURED_CHAT)
    const ownedV3 = projected.sessions.find((s) => s.sessionId === V3_SESSION_ID)
    expect(ownedV3?.structuredSession).toEqual({
      sessionId: 'session-alpha',
      workspaceId: 'workspace-1'
    })
    expect(() =>
      assertLegacyAiVaultResumeAllowed({
        agent: 'kiro',
        filePath: manifestPath,
        codexHome: null,
        executionHostId: 'local'
      })
    ).toThrow('agent_session_conflict')
  })

  it('pins KIRO_HOME to the manifest home on terminal resume across POSIX, PowerShell, cmd, and WSL', async () => {
    const winManifest = `C:\\Users\\Ada\\.kiro\\sessions\\5fab923ac92fb45c\\${V3_SESSION_ID}\\session.json`
    const posixManifest = `/home/ada/.kiro/sessions/5fab923ac92fb45c/${V3_SESSION_ID}/session.json`
    const v2Manifest = `D:\\custom-kiro\\sessions\\cli\\${V2_SESSION_ID}.json`
    const wslManifest = `\\\\wsl.localhost\\Ubuntu\\home\\ada\\.kiro\\sessions\\5fab923ac92fb45c\\${V3_SESSION_ID}\\session.json`

    expect(kiroHomeFromSessionFilePath(winManifest)).toBe('C:\\Users\\Ada\\.kiro')
    expect(kiroHomeFromSessionFilePath(posixManifest)).toBe('/home/ada/.kiro')
    expect(kiroHomeFromSessionFilePath(v2Manifest)).toBe('D:\\custom-kiro')
    expect(kiroHomeFromSessionFilePath(`/sessions/h/${V3_SESSION_ID}/session.json`)).toBeNull()
    expect(
      kiroHomeFromSessionFilePath(`C:\\sessions\\h\\${V3_SESSION_ID}\\session.json`)
    ).toBeNull()

    const psStartup = buildAiVaultLocalResumeStartup({
      session: {
        agent: 'kiro',
        sessionId: V3_SESSION_ID,
        cwd: 'C:\\Users\\Ada\\My Project',
        codexHome: null,
        filePath: winManifest
      },
      host: { platform: 'win32', codexHome: null, liveShell: 'powershell' },
      settings: undefined,
      embedCwd: true
    })
    expect(psStartup.env).toMatchObject({ KIRO_HOME: 'C:\\Users\\Ada\\.kiro' })
    expect(psStartup.command).toContain("$env:KIRO_HOME='C:\\Users\\Ada\\.kiro'")

    const posixStartup = buildAiVaultLocalResumeStartup({
      session: {
        agent: 'kiro',
        sessionId: V3_SESSION_ID,
        cwd: '/home/ada/repo',
        codexHome: null,
        filePath: wslManifest
      },
      host: { platform: 'linux', codexHome: null, liveShell: undefined },
      settings: undefined,
      embedCwd: true
    })
    expect(posixStartup.env).toMatchObject({ KIRO_HOME: '/home/ada/.kiro' })
    expect(posixStartup.command).toContain("KIRO_HOME='/home/ada/.kiro' kiro-cli")

    // Owned native chat resume guard still catches KIRO_HOME-prefixed commands.
    installOwnership({
      handle: { transport: 'acp', agent: 'kiro', nativeId: V3_SESSION_ID },
      providerSessionId: V3_SESSION_ID
    })
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(posixStartup.command, async () => undefined)
    ).rejects.toThrow('agent_session_conflict')
  })

  it('scopes path-derived ownership matches to the request execution namespace (local vs WSL distro)', () => {
    installOwnership({
      handle: { transport: 'acp', agent: 'kiro', nativeId: V3_SESSION_ID },
      providerSessionId: V3_SESSION_ID,
      wslDistro: 'Ubuntu'
    })
    const localManifest = `C:\\Users\\Ada\\.kiro\\sessions\\h\\${V3_SESSION_ID}\\session.json`
    const sameDistroManifest = `\\\\wsl.localhost\\ubuntu\\home\\ada\\.kiro\\sessions\\h\\${V3_SESSION_ID}\\session.json`
    const otherDistroManifest = `\\\\wsl.localhost\\Debian\\home\\ada\\.kiro\\sessions\\h\\${V3_SESSION_ID}\\session.json`

    // A WSL-distro chat must not block a local path or a different distro's path.
    expect(() =>
      assertLegacyAiVaultResumeAllowed({
        agent: 'kiro',
        filePath: localManifest,
        codexHome: null,
        executionHostId: 'local'
      })
    ).not.toThrow()
    expect(findResumeOwnership({ agent: 'kiro', filePath: otherDistroManifest })).toBeNull()
    expect(findResumeOwnership({ agent: 'kiro', filePath: sameDistroManifest })).toMatchObject({
      providerSessionId: V3_SESSION_ID,
      wslDistro: 'Ubuntu'
    })
  })
})
