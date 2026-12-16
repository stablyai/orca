import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => home.dir }
})

home.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-grok-agent-host-history-')))
vi.stubEnv('GROK_HOME', '')
const { scanAiVaultSessions } = await import('../../session-scanner')
const { isolatedScanRoots, writeJsonlFile } =
  await import('../../scanner-fixtures/session-scanner-test-fixtures')
const { deleteAiVaultSessionFile } = await import('../../deletion/session-delete')
const { aiVaultSessionLogFilePath } =
  await import('../../../../shared/ai-vault/session-display/ai-vault-session-log-resource')
const { validateAiVaultSessionDeleteTarget } = await import('../../deletion/session-delete-target')
const { GROK_AGENT_SOURCE } = await import('./session-scanner-grok-sources')
const { LOCAL_EXECUTION_HOST_ID } = await import('../../../../shared/execution-host/execution-host')

afterAll(async () => {
  vi.unstubAllEnvs()
  await rm(home.dir, { recursive: true, force: true })
})

it('indexes Grok agent-host transcripts with their own metadata and keeps history actions bounded', async () => {
  const folder = join(home.dir, 'workspace')
  const movedFolder = join(home.dir, 'renamed-workspace')
  await mkdir(folder)
  await mkdir(movedFolder)
  const roots = { ...isolatedScanRoots(home.dir), grokSessionsDir: undefined }
  const oldId = '11111111-1111-4111-8111-111111111111'
  const terminalId = '22222222-2222-4222-8222-222222222222'
  const desktopId = '33333333-3333-4333-8333-333333333333'
  const unscopedId = '44444444-4444-4444-8444-444444444444'
  const oldDir = join(home.dir, '.grok', 'sessions', 'old-group', oldId)
  await mkdir(oldDir, { recursive: true })
  await writeFile(
    join(oldDir, 'summary.json'),
    JSON.stringify({
      info: { id: oldId, cwd: folder },
      generated_title: 'Legacy CLI',
      num_messages: 2
    })
  )
  await writeJsonlFile(join(oldDir, 'chat_history.jsonl'), [
    { type: 'user', content: 'Legacy ask' },
    { type: 'assistant', content: 'Legacy answer' }
  ])
  const oldTime = new Date('2026-12-01T12:00:00Z')
  await utimes(join(oldDir, 'summary.json'), oldTime, oldTime)

  const records = [
    {
      host: 'agent-host',
      id: terminalId,
      title: 'Terminal name',
      time: '2026-12-02T12:00:00Z',
      cwd: folder
    },
    {
      host: 'agent-host-daemon',
      id: desktopId,
      title: 'Desktop name',
      time: '2026-12-03T12:00:00Z',
      cwd: folder
    },
    {
      host: 'agent-host-daemon',
      id: unscopedId,
      title: 'No workspace',
      time: '2026-12-04T12:00:00Z',
      cwd: null
    }
  ]
  for (const row of records) {
    const transcript = join(
      home.dir,
      '.grok',
      row.host,
      'projects',
      'opaque-bucket',
      'agent-transcripts',
      row.id,
      `${row.id}.jsonl`
    )
    await writeJsonlFile(transcript, [
      {
        role: 'user',
        timestamp: row.time,
        message: { content: '<user_info>OS: linux</user_info>\n<rules>be brief</rules>' }
      },
      {
        role: 'user',
        timestamp: row.time,
        message: { content: [{ type: 'text', text: 'First request' }] }
      },
      { role: 'assistant', timestamp: row.time, message: { content: 'Recorded answer' } }
    ])
    const metadata = join(home.dir, '.grok', row.host, 'sessions', row.id, 'meta.json')
    await mkdir(dirname(metadata), { recursive: true })
    await writeFile(
      metadata,
      JSON.stringify({
        schemaVersion: 1,
        sessionId: row.id,
        title: row.title,
        createdAtMs: Date.parse(row.time),
        updatedAtMs: Date.parse(row.time),
        ...(row.cwd ? { workspacePaths: [row.cwd] } : {})
      })
    )
    await utimes(transcript, new Date(row.time), new Date(row.time))
  }

  const global = await scanAiVaultSessions(roots)
  expect(
    global.sessions
      .map(({ sessionId, agent, cwd, title, messageCount }) => ({
        sessionId,
        agent,
        cwd,
        title,
        messageCount
      }))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  ).toEqual([
    { sessionId: oldId, agent: 'grok', cwd: folder, title: 'Legacy CLI', messageCount: 2 },
    { sessionId: terminalId, agent: 'grok', cwd: folder, title: 'Terminal name', messageCount: 2 },
    { sessionId: desktopId, agent: 'grok', cwd: folder, title: 'Desktop name', messageCount: 2 },
    { sessionId: unscopedId, agent: 'grok', cwd: null, title: 'No workspace', messageCount: 2 }
  ])
  const scoped = await scanAiVaultSessions({
    ...roots,
    scopePaths: [folder],
    scopeOnly: true,
    limitPerAgent: 1
  })
  expect(scoped.sessions.map((session) => session.sessionId).sort()).toEqual([
    oldId,
    terminalId,
    desktopId
  ])
  expect(
    (await scanAiVaultSessions({ ...roots, limitPerAgent: 1 })).sessions.map((s) => s.sessionId)
  ).toEqual([unscopedId])
  const override = await scanAiVaultSessions({
    ...roots,
    grokSessionsDir: join(home.dir, '.grok', 'sessions')
  })
  expect(override.sessions.map((session) => session.sessionId)).toEqual([oldId])

  const metadata = join(home.dir, '.grok', 'agent-host-daemon', 'sessions', desktopId, 'meta.json')
  await writeFile(
    metadata,
    JSON.stringify({
      schemaVersion: 1,
      sessionId: desktopId,
      title: 'Renamed desktop conversation',
      workspacePaths: [movedFolder],
      createdAtMs: Date.parse('2026-12-03T11:00:00Z'),
      updatedAtMs: Date.parse('2026-12-05T12:00:00Z')
    })
  )
  const refreshed = (await scanAiVaultSessions(roots)).sessions.find(
    (s) => s.sessionId === desktopId
  )!
  expect(refreshed).toMatchObject({
    agent: 'grok',
    cwd: movedFolder,
    title: 'Renamed desktop conversation',
    messageCount: 2,
    createdAt: '2026-12-03T11:00:00.000Z',
    updatedAt: '2026-12-05T12:00:00.000Z'
  })
  expect(
    (
      await scanAiVaultSessions({ ...roots, scopePaths: [movedFolder], scopeOnly: true })
    ).sessions.map((s) => s.sessionId)
  ).toEqual([desktopId])
  expect(aiVaultSessionLogFilePath(refreshed)).toBe(refreshed.filePath)

  await appendFile(
    refreshed.filePath,
    `${JSON.stringify({
      role: 'assistant',
      timestamp: '2026-12-05T12:01:00Z',
      message: { content: 'Later answer' }
    })}\n`
  )
  const grown = (await scanAiVaultSessions(roots)).sessions.find((s) => s.sessionId === desktopId)!
  expect(grown).toMatchObject({ messageCount: 3, updatedAt: '2026-12-05T12:01:00.000Z' })
  expect(grown.previewMessages.map((message) => message.text)).toEqual([
    'First request',
    'Recorded answer',
    'Later answer'
  ])

  await rm(metadata)
  const withoutMetadata = (await scanAiVaultSessions(roots)).sessions.find(
    (s) => s.sessionId === desktopId
  )!
  expect(withoutMetadata).toMatchObject({ cwd: null, title: 'First request', messageCount: 3 })

  const sibling = join(dirname(refreshed.filePath), 'keep.txt')
  await writeFile(sibling, 'unrelated file')
  expect(
    await deleteAiVaultSessionFile(
      {
        agent: 'grok',
        sessionId: desktopId,
        filePath: refreshed.filePath,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        rootOptions: roots
      },
      ({ path, kind }) => rm(path, { recursive: kind === 'directory' })
    )
  ).toEqual({ outcome: 'deleted' })
  await expect(stat(refreshed.filePath)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(sibling, 'utf-8')).toBe('unrelated file')

  const straySummary = join(dirname(dirname(refreshed.filePath)), 'summary.json')
  await writeFile(straySummary, JSON.stringify({ info: { id: 'stray' } }))
  expect(
    validateAiVaultSessionDeleteTarget({
      agent: 'grok',
      filePath: straySummary,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      rootOptions: roots
    })
  ).toMatchObject({ allowed: false, reason: 'undiscoverable-path' })
  expect(
    GROK_AGENT_SOURCE.filePredicate?.(
      'C:\\Users\\me\\.grok\\AGENT-HOST\\PROJECTS\\slug\\agent-transcripts\\summary.json'
    )
  ).toBe(false)
  expect(
    GROK_AGENT_SOURCE.filePredicate?.(
      'C:\\Users\\me\\.grok\\Agent-Host-Daemon\\Projects\\summary.json'
    )
  ).toBe(false)

  const crossRootLink = join(home.dir, '.grok', 'sessions', 'escape-link')
  await symlink(
    join(home.dir, '.grok', 'agent-host-daemon'),
    crossRootLink,
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  expect(
    await deleteAiVaultSessionFile(
      {
        agent: 'grok',
        filePath: join(crossRootLink, 'projects', 'summary.json'),
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        rootOptions: roots
      },
      ({ path, kind }) => rm(path, { recursive: kind === 'directory' })
    )
  ).toEqual({ outcome: 'rejected', agent: 'grok', reason: 'path-outside-known-roots' })
  await rm(crossRootLink, { recursive: true })
})

it('keeps readable transcripts visible while failed metadata is retried', async () => {
  const sessionId = '55555555-5555-4555-8555-555555555555'
  const hostRoot = join(home.dir, '.grok', 'agent-host-daemon')
  const transcript = join(
    hostRoot,
    'projects',
    'metadata-retry',
    'agent-transcripts',
    sessionId,
    `${sessionId}.jsonl`
  )
  await writeJsonlFile(transcript, [
    { role: 'user', message: { content: 'Readable conversation' } },
    { role: 'assistant', message: { content: 'Available answer' } }
  ])
  const metadata = join(hostRoot, 'sessions', sessionId, 'meta.json')
  await mkdir(metadata, { recursive: true })
  const roots = { ...isolatedScanRoots(home.dir), grokSessionsDir: undefined }
  const scanSession = async () =>
    (await scanAiVaultSessions(roots)).sessions.find((session) => session.sessionId === sessionId)
  const fallback = {
    agent: 'grok',
    cwd: null,
    title: 'Readable conversation',
    messageCount: 2,
    previewMessages: [{ text: 'Readable conversation' }, { text: 'Available answer' }]
  }
  expect(await scanSession()).toMatchObject(fallback)

  await rm(metadata, { recursive: true })
  const folder = join(home.dir, 'metadata-recovered-workspace')
  const recoveredMetadata = JSON.stringify({
    sessionId,
    title: 'Recovered title',
    workspacePaths: [folder]
  })
  const metadataTime = new Date('2026-12-05T12:00:00Z')
  await writeFile(metadata, `!${recoveredMetadata.slice(1)}`)
  await utimes(metadata, metadataTime, metadataTime)
  expect(await scanSession()).toMatchObject(fallback)

  await writeFile(metadata, recoveredMetadata)
  await utimes(metadata, metadataTime, metadataTime)
  expect(await scanSession()).toMatchObject({
    ...fallback,
    cwd: folder,
    title: 'Recovered title'
  })
})
