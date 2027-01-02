import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildShellCommandFromArgv } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { buildAiVaultLocalResumeStartup } from '#shared/ai-vault/resume/ai-vault-resume-startup'
import { aiVaultSessionLogFilePath } from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import { isolatedScanRoots } from '../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../ai-vault/session-scanner'
import { clearVibeLegacyImportCache } from '../native-chat/transcript-history/mistral-vibe/vibe-legacy-duplicates'
import {
  resolveVibeHistoryResumeEnv,
  resolveVibeHistoryStores
} from '../native-chat/transcript-history/mistral-vibe/vibe-history-stores'
import { VIBE_TRANSCRIPT_IMPORT } from '../native-chat/transcript-history/mistral-vibe/vibe-transcript'
import { readNativeChatTranscript } from '../native-chat/transcript-reader'
import { applyManagedDataAccountEnvironment } from './launch-environment'
import * as accounts from './service'

const SHARED_ID = '11111111-aaaa-4aaa-8aaa-000000000001'
const COPIED_ID = '22222222-bbbb-4bbb-8bbb-000000000002'
const CHILD_ID = '33333333-cccc-4ccc-8ccc-000000000003'
const IMPORTED_ID = '44444444-dddd-4ddd-8ddd-000000000004'
const DAMAGED_ID = '55555555-eeee-4eee-8eee-000000000005'
const LOST_ID = '66666666-ffff-4fff-8fff-000000000006'
const LINKED_ID = '77777777-aaaa-4aaa-8aaa-000000000007'
const OTHER_PREFIX_ID = 'aaaaaaaa-bbbb-4bbb-8bbb-00000000000a'

// Records as Vibe's own session logger writes them: no timestamps, tool arguments as a JSON string.
const LOG = [
  { role: 'user', content: 'Summarise the README.', injected: false, message_id: 'm-user' },
  {
    role: 'assistant',
    content: 'I will read it first.',
    injected: false,
    reasoning_content: 'The user wants a summary.',
    reasoning_message_id: 'm-reasoning',
    tool_calls: [
      {
        id: 'call_1',
        index: 0,
        function: { name: 'read_file', arguments: '{"path": "README.md"}' },
        type: 'function'
      }
    ],
    message_id: 'm-assistant'
  },
  { role: 'tool', content: '# Demo', injected: false, name: 'read_file', tool_call_id: 'call_1' },
  { role: 'user', content: 'hidden middleware note', injected: true },
  { role: 'assistant', content: 'It is a demo.', injected: false }
]
  .map((record) => JSON.stringify(record))
  .join('\n')

let root: string
let service: accounts.ManagedDataAccountService

async function writeSession(
  saveDir: string,
  folder: string,
  sessionId: string,
  meta: Record<string, unknown> = {},
  log: string | null = LOG
): Promise<string> {
  const directory = join(saveDir, folder)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'meta.json'),
    JSON.stringify({
      session_id: sessionId,
      parent_session_id: null,
      start_time: '2025-03-04T10:00:00.000000+00:00',
      end_time: '2025-03-04T10:05:00.000000+00:00',
      environment: { working_directory: join(root, 'project') },
      username: 'tester',
      title: null,
      config: { active_model: 'devstral-synthetic' },
      import_provenance: null,
      stats: {
        session_prompt_tokens: 1200,
        session_completion_tokens: 340,
        input_price_per_million: 0.4,
        output_price_per_million: 2
      },
      total_messages: 5,
      ...meta
    })
  )
  if (log !== null) {
    await writeFile(join(directory, 'messages.jsonl'), log)
  }
  return join(directory, 'meta.json')
}

async function snapshot(directory: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)
      files[relative(directory, path)] = createHash('sha256')
        .update(await readFile(path))
        .digest('hex')
    }
  }
  return files
}

async function scan() {
  clearVibeLegacyImportCache()
  const stores = await resolveVibeHistoryStores()
  const result = await scanAiVaultSessions({
    ...isolatedScanRoots(root),
    wslHomeDirs: [],
    mistralVibeSessionDirs: stores.map((store) => store.rootDir),
    mistralVibeLegacyPrefixes: Object.fromEntries(
      stores.map((store) => [store.legacyRootDir, [store.prefix]])
    )
  })
  return {
    sessions: result.sessions.filter((row) => row.agent === 'mistral-vibe'),
    issues: result.issues.filter((issue) => issue.agent === 'mistral-vibe')
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-vibe-legacy-history-'))
  await mkdir(join(root, 'project'))
  vi.stubEnv('VIBE_HOME', join(root, 'system'))
  vi.stubEnv('MISTRAL_API_KEY', 'synthetic-system-key')
  service = new accounts.ManagedDataAccountService(join(root, 'managed-data-accounts'))
  vi.spyOn(accounts, 'getManagedDataAccountService').mockReturnValue(service)
  await writeFile(join(root, 'auth_mechanism.json'), '{"version":1,"mechanism":"api_key"}')
  await writeFile(join(root, '.env'), 'MISTRAL_API_KEY="synthetic-key"')
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('lists, reads and resumes earlier-format Vibe sessions per account without touching them', async () => {
  const systemSave = join(root, 'system', 'logs', 'session')
  await service.add('mistral-vibe', root, 'A')
  const managedHome = service.launchEnvironment('mistral-vibe').VIBE_HOME
  const managedSave = join(root, 'separate-history')
  await writeFile(
    join(managedHome, 'config.toml'),
    `[session_logging]\nsave_dir = ${JSON.stringify(managedSave)}\nsession_prefix = "vibe"`
  )
  await service.add('mistral-vibe', root, 'B')

  const systemMeta = await writeSession(systemSave, 'session_20250304_100000_11111111', SHARED_ID, {
    title: 'System copy'
  })
  // The same ID in another account is that account's own conversation.
  const managedMeta = await writeSession(managedSave, 'vibe_20250304_100000_11111111', SHARED_ID, {
    title: 'Managed copy'
  })
  const older = await writeSession(systemSave, 'session_20250304_100000_22222222', COPIED_ID, {
    title: 'Older copy'
  })
  const newer = await writeSession(systemSave, 'session_20250305_100000_22222222', COPIED_ID)
  await utimes(join(older, '..', 'messages.jsonl'), new Date(1_000_000), new Date(1_000_000))
  await utimes(join(newer, '..', 'messages.jsonl'), new Date(2_000_000), new Date(2_000_000))
  // Vibe finds only folders named with the store's current prefix, so another prefix cannot resume.
  await writeSession(systemSave, 'vibe_20250304_100000_aaaaaaaa', OTHER_PREFIX_ID)
  await writeSession(systemSave, 'session_20250304_100000_33333333', CHILD_ID, {
    parent_session_id: SHARED_ID
  })
  await writeSession(systemSave, 'session_20250304_100000_44444444', IMPORTED_ID)
  await mkdir(join(systemSave, 'unified', 'copy-of-imported'), { recursive: true })
  await writeFile(
    join(systemSave, 'unified', 'copy-of-imported', 'listing-summary.json'),
    JSON.stringify({
      entry: { import_provenance: { source: { backend: 'legacy', session_id: IMPORTED_ID } } }
    })
  )
  const damaged = await writeSession(
    systemSave,
    'session_20250304_100000_55555555',
    DAMAGED_ID,
    {},
    `${LOG}\n{"role": "assistant", "content": "cut o`
  )
  const lost = await writeSession(systemSave, 'session_20250304_100000_66666666', LOST_ID, {}, null)
  const mismatched = await writeSession(systemSave, 'session_20250304_100000_99999999', LOST_ID)
  const corrupt = join(systemSave, 'session_20250304_100000_88888888', 'meta.json')
  await mkdir(join(corrupt, '..'), { recursive: true })
  await writeFile(corrupt, '{"session_id": "88888888-')
  let linked: string | null = null
  if (process.platform !== 'win32') {
    linked = await writeSession(systemSave, 'session_20250304_100000_77777777', LINKED_ID, {}, null)
    await writeFile(join(root, 'outside.jsonl'), LOG)
    await symlink(join(root, 'outside.jsonl'), join(linked, '..', 'messages.jsonl'))
  }
  const before = [await snapshot(systemSave), await snapshot(managedSave)]

  const { sessions, issues } = await scan()

  expect(
    sessions
      .map((row) => ({
        sessionId: row.sessionId,
        filePath: row.filePath,
        title: row.title,
        cwd: row.cwd,
        model: row.model,
        messageCount: row.messageCount,
        totalTokens: row.totalTokens,
        preview: row.previewMessages.map((message) => message.text)
      }))
      .sort((a, b) => a.title.localeCompare(b.title))
  ).toEqual(
    [
      ['Managed copy', SHARED_ID, managedMeta],
      ['Summarise the README.', COPIED_ID, newer],
      ['System copy', SHARED_ID, systemMeta]
    ].map(([title, sessionId, filePath]) => ({
      sessionId,
      filePath,
      title,
      cwd: join(root, 'project'),
      model: 'devstral-synthetic',
      messageCount: 5,
      totalTokens: 1540,
      preview: ['Summarise the README.']
    }))
  )
  expect(issues.map((issue) => issue.path).sort()).toEqual(
    // A linked log is refused for its own session; its store still has an observable revision.
    [damaged, lost, mismatched, corrupt, ...(linked ? [linked] : [])].sort()
  )

  const managedRow = sessions.find((row) => row.filePath === managedMeta)
  expect.assert(managedRow)
  expect(aiVaultSessionLogFilePath(managedRow)).toBe(join(managedMeta, '..', 'messages.jsonl'))
  const transcript = await readNativeChatTranscript('mistral-vibe', SHARED_ID, {
    filePath: managedMeta
  })
  expect.assert('messages' in transcript)
  expect(transcript.messages.map((message) => [message.id, message.role, message.blocks])).toEqual([
    ['m-user', 'user', [{ type: 'text', text: 'Summarise the README.' }]],
    ['m-reasoning', 'reasoning', [{ type: 'text', text: 'The user wants a summary.' }]],
    ['m-assistant', 'assistant', [{ type: 'text', text: 'I will read it first.' }]],
    [
      'call_1',
      'assistant',
      [{ type: 'tool-call', callId: 'call_1', name: 'read_file', input: { path: 'README.md' } }]
    ],
    [
      'call_1:result',
      'tool',
      [{ type: 'tool-result', callId: 'call_1', output: '# Demo', isError: false }]
    ],
    ['history:4:assistant', 'assistant', [{ type: 'text', text: 'It is a demo.' }]]
  ])
  for (const [sessionId, filePath, error] of [
    [DAMAGED_ID, damaged, 'Vibe conversation record is damaged'],
    [LOST_ID, lost, 'Vibe conversation has no saved messages'],
    [COPIED_ID, systemMeta, 'Vibe transcript belongs to another session']
  ]) {
    expect(await readNativeChatTranscript('mistral-vibe', sessionId, { filePath })).toEqual({
      error
    })
  }

  // Vibe resumes such a session under a new ID, so Chat must refuse instead of losing it.
  await expect(
    VIBE_TRANSCRIPT_IMPORT.admitTranscriptPath({
      store: managedHome,
      transcriptPath: managedMeta
    })
  ).rejects.toThrow('Resume it in a terminal')
  await expect(
    VIBE_TRANSCRIPT_IMPORT.admitTranscriptPath({
      store: managedHome,
      transcriptPath: systemMeta
    })
  ).resolves.toBeNull()

  await writeFile(
    join(root, 'probe.cjs'),
    'console.log(JSON.stringify([process.env.VIBE_HOME, ...process.argv.slice(2)]))'
  )
  for (const [filePath, home] of [
    [managedMeta, managedHome],
    [systemMeta, join(root, 'system')]
  ]) {
    const session = sessions.find((row) => row.filePath === filePath)
    expect.assert(session)
    const startup = buildAiVaultLocalResumeStartup({
      session,
      host: { platform: process.platform, liveShell: undefined, codexHome: null },
      settings: null,
      commandOverride: buildShellCommandFromArgv(
        [process.execPath, join(root, 'probe.cjs')],
        process.platform === 'win32' ? 'cmd' : 'posix'
      ),
      embedCwd: false
    })
    const env = await resolveVibeHistoryResumeEnv({ ...startup.env }, true)
    expect(session.agent).toBe('mistral-vibe')
    applyManagedDataAccountEnvironment(env, { launchAgent: 'mistral-vibe' })
    const output = execSync(startup.command, {
      cwd: startup.cwd,
      env,
      windowsHide: true,
      encoding: 'utf8'
    })
    expect(JSON.parse(output)).toEqual([home, '--resume', SHARED_ID])
  }

  expect([await snapshot(systemSave), await snapshot(managedSave)]).toEqual(before)
})
