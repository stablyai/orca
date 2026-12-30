import { appendFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../ai-vault/session-scanner'
import { prepareLegacyTranscriptImport } from '../native-chat/agent-session-journal/history-import/journal-legacy-import'
import { QODER_CN_TRANSCRIPT_IMPORT } from './qoder-cn-transcript-import'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-qoder-cn-history-'))
  roots.push(root)
  return root
}

function conversation(sessionId: string, cwd: string) {
  return [
    {
      type: 'user',
      uuid: 'prompt-id',
      sessionId,
      cwd,
      gitBranch: 'main',
      entrypoint: 'cli',
      timestamp: '2026-12-08T08:00:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'Find my conversation' }] }
    },
    {
      type: 'assistant',
      uuid: 'reply-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:01.000Z',
      message: {
        role: 'assistant',
        model: 'qwen4-max',
        content: [{ type: 'text', text: 'Qoder CN answer' }]
      }
    }
  ]
}

it('discovers and incrementally parses CN history with its own identity and Windows cwd', async () => {
  const root = await fixtureRoot()
  const options = {
    ...isolatedScanRoots(root),
    qoderCnProjectsDir: join(root, 'qoder-cn-account', 'projects'),
    wslHomeDirs: [],
    platform: 'win32' as const
  }
  const cwd = 'D:\\workspace\\project'
  const file = join(options.qoderCnProjectsDir, 'D--workspace-project', 'cn-session.jsonl')
  await writeJsonlFile(file, conversation('cn-session', cwd))
  await writeJsonlFile(
    join(options.qoderProjectsDir, 'D--workspace-project', 'international.jsonl'),
    conversation('international', cwd)
  )
  await writeJsonlFile(
    join(
      options.qoderCnProjectsDir,
      'D--workspace-project',
      'cn-session',
      'subagents',
      'child.jsonl'
    ),
    conversation('child', cwd)
  )

  const result = await scanAiVaultSessions(options)
  expect(result.issues).toEqual([])
  expect(result.sessions.map(({ agent, sessionId }) => [agent, sessionId]).sort()).toEqual([
    ['qoder', 'international'],
    ['qoder-cn', 'cn-session']
  ])
  const cn = result.sessions.find((session) => session.agent === 'qoder-cn')!
  expect(cn.cwd).toBe(cwd)
  expect(cn.resumeCommand).toContain('qoderclicn --resume')
  expect(cn.resumeCommand).toContain('QODERCN_CONFIG_DIR=')
  await appendFile(
    file,
    `${JSON.stringify({ ...conversation('cn-session', cwd)[0], uuid: 'followup' })}\n`
  )
  const appended = await scanAiVaultSessions({ ...options, scopeOnly: true, scopePaths: [cwd] })
  expect(appended.sessions.find((session) => session.agent === 'qoder-cn')?.messageCount).toBe(3)
})

it('imports only the selected CN store and validates the provider identity and workspace', async () => {
  const root = await fixtureRoot()
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const home = join(root, 'qoder-cn-account')
  const store = join(home, 'projects')
  const file = join(store, 'workspace', 'cn-session.jsonl')
  await writeJsonlFile(file, [
    ...conversation('cn-session', cwd),
    { type: 'workspace-directories', directories: [join(root, 'other-workspace')] }
  ])
  expect(
    await QODER_CN_TRANSCRIPT_IMPORT.findTranscript({
      providerSessionId: 'cn-session',
      store,
      launchEnv: {},
      workspaceCwd: cwd,
      strictErrors: true
    })
  ).toBe(file)
  expect(
    await QODER_CN_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath: file })
  ).toBe(await realpath(file))

  const source = { providerSessionId: 'cn-session', workspaceCwd: cwd, conversationStore: store }
  const imported = await prepareLegacyTranscriptImport({
    agent: 'qoder-cn',
    sessionId: 'cn-session',
    options: { filePath: file, source }
  })
  expect(imported.ok).toBe(true)
  if (!imported.ok) {
    throw new Error(imported.error)
  }
  expect(imported.items.map((item) => item.identity)).toEqual([
    { provider: 'legacy', agent: 'qoder-cn', sessionId: 'cn-session', recordId: 'prompt-id' },
    { provider: 'legacy', agent: 'qoder-cn', sessionId: 'cn-session', recordId: 'reply-id' }
  ])
  const otherFolder = join(root, 'other-workspace')
  await mkdir(otherFolder)
  for (const mismatched of [
    { ...source, providerSessionId: 'another-session' },
    { ...source, workspaceCwd: otherFolder }
  ]) {
    const rejected = await prepareLegacyTranscriptImport({
      agent: 'qoder-cn',
      sessionId: mismatched.providerSessionId,
      options: { filePath: file, source: mismatched }
    })
    expect(rejected.ok).toBe(false)
  }
  const outside = join(root, 'outside.jsonl')
  await writeJsonlFile(outside, conversation('cn-session', cwd))
  expect(
    await QODER_CN_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath: outside })
  ).toBeNull()
})

it('imports CN conversations whose cwd is recorded only in workspace-directories', async () => {
  const root = await fixtureRoot()
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const store = join(root, 'account', 'projects')
  const file = join(store, 'workspace', 'metadata-session.jsonl')
  await writeJsonlFile(file, [
    { type: 'workspace-directories', directories: [cwd, join(root, 'other-workspace')] },
    ...conversation('metadata-session', cwd).map((record) => ({ ...record, cwd: undefined }))
  ])

  const imported = await prepareLegacyTranscriptImport({
    agent: 'qoder-cn',
    sessionId: 'metadata-session',
    options: {
      filePath: file,
      source: { providerSessionId: 'metadata-session', workspaceCwd: cwd, conversationStore: store }
    }
  })
  expect(imported.ok).toBe(true)
  if (!imported.ok) {
    throw new Error(imported.error)
  }
  expect(imported.items.map((item) => item.identity)).toEqual([
    { provider: 'legacy', agent: 'qoder-cn', sessionId: 'metadata-session', recordId: 'prompt-id' },
    { provider: 'legacy', agent: 'qoder-cn', sessionId: 'metadata-session', recordId: 'reply-id' }
  ])
})

it('rejects CN records with a different identity after a cwd-only opening record', async () => {
  const root = await fixtureRoot()
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const store = join(root, 'account', 'projects')
  const file = join(store, 'workspace', 'cn-session.jsonl')
  await writeJsonlFile(file, [{ type: 'system', cwd }, ...conversation('another-session', cwd)])

  const imported = await prepareLegacyTranscriptImport({
    agent: 'qoder-cn',
    sessionId: 'cn-session',
    options: {
      filePath: file,
      source: { providerSessionId: 'cn-session', workspaceCwd: cwd, conversationStore: store }
    }
  })
  expect(imported).toMatchObject({
    ok: false,
    error: 'The saved conversation does not match the requested provider identity.'
  })
})

it('separates shared-root Qoder and CN cache identities across scans and appends', async () => {
  const root = await fixtureRoot()
  const cwd = join(root, 'workspace')
  const options = { ...isolatedScanRoots(root), wslHomeDirs: [] }
  options.qoderCnProjectsDir = options.qoderProjectsDir
  const file = join(options.qoderProjectsDir, 'workspace', 'shared-session.jsonl')
  await writeJsonlFile(file, conversation('shared-session', cwd))

  for (let scan = 0; scan < 2; scan++) {
    const result = await scanAiVaultSessions(options)
    expect(result.issues).toEqual([])
    expect(result.sessions.map(({ agent, messageCount }) => [agent, messageCount]).sort()).toEqual([
      ['qoder', 2],
      ['qoder-cn', 2]
    ])
    const international = result.sessions.find((session) => session.agent === 'qoder')!
    const cn = result.sessions.find((session) => session.agent === 'qoder-cn')!
    expect(international.sessionId).toBe('shared-session')
    expect(cn.sessionId).toBe('shared-session')
    expect(international.resumeCommand).toContain('qodercli --resume')
    expect(cn.resumeCommand).toContain('qoderclicn --resume')
  }

  await appendFile(
    file,
    `${JSON.stringify({ ...conversation('shared-session', cwd)[0], uuid: 'followup' })}\n`
  )
  const appended = await scanAiVaultSessions({ ...options, scopeOnly: true, scopePaths: [cwd] })
  expect(appended.sessions.map(({ agent, messageCount }) => [agent, messageCount]).sort()).toEqual([
    ['qoder', 3],
    ['qoder-cn', 3]
  ])
})
