import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiVaultSessionLogFilePath } from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { kiroHomeFromSessionFilePath } from '../../../../shared/ai-vault/resume/ai-vault-resume-path'
import { buildAiVaultLocalResumeStartup } from '../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeJsonlFile } from '../../scanner-fixtures/session-scanner-test-fixtures'
import type { FileWithMtime } from '../../session-scanner-types'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../structured-sessions/structured-session-ownership'
import { installOwnership } from '../../structured-sessions/structured-session-ownership.test-support'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import { MAX_SESSION_TRANSCRIPT_RECORD_BYTES } from '../../transcripts/session-transcript-record-budget'
import {
  isKiroV3SessionManifestPath,
  kiroV3SessionDirectoryPredicate,
  parseKiroV3SessionFile
} from './session-scanner-kiro-v3-parser'

const V2_SESSION_ID = '0b5e1c2a-3d4f-4a5b-8c6d-7e8f9a0b1c2d'
const V3_SESSION_ID = 'sess_dc17e658-cf15-4822-80df-0f356f21879a'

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
})

describe('Kiro V3 end-to-end discovery, search indexing, dedup, and native chat ownership', () => {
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
})
