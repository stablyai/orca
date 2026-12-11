import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeJsonlFile } from '../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { prepareLegacyTranscriptImport } from '../native-chat/agent-session-journal/history-import/journal-legacy-import'
import { adoptsCliConversations } from '../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { QODER_LAUNCH_SPEC } from './qoder-acp-launch-spec'
import { QODER_TRANSCRIPT_IMPORT } from './qoder-transcript-import'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function conversation(sessionId: string, cwd: string) {
  return [
    {
      type: 'user',
      uuid: 'prompt-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'Say hi' }] }
    },
    {
      type: 'assistant',
      uuid: 'thinking-id',
      parentUuid: 'prompt-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:01.000Z',
      message: {
        role: 'assistant',
        stop_reason: null,
        content: [{ type: 'thinking', thinking: 'The user wants a greeting.' }]
      }
    },
    {
      type: 'assistant',
      uuid: 'reply-id',
      parentUuid: 'thinking-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:02.000Z',
      message: {
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Hi!' }]
      }
    },
    {
      type: 'user',
      uuid: 'interrupt-id',
      parentUuid: 'reply-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:03.000Z',
      message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }
    }
  ]
}

describe('QODER_TRANSCRIPT_IMPORT', () => {
  it('is registered on the Qoder launch spec and keeps stores under the selected config home', () => {
    expect(QODER_LAUNCH_SPEC.transcriptImport).toBe(QODER_TRANSCRIPT_IMPORT)
    expect(adoptsCliConversations('qoder')).toBe(true)
    expect(adoptsCliConversations('qoder-cn')).toBe(false)
    expect(
      QODER_TRANSCRIPT_IMPORT.conversationStore({
        accountHome: { variable: 'QODER_CONFIG_DIR', path: '/custom/qoder' },
        launchEnv: {}
      })
    ).toBe(join('/custom/qoder', 'projects'))
    const candidates = QODER_TRANSCRIPT_IMPORT.accountHomeCandidates({
      settings: {},
      selectedAccountHome: { variable: 'QODER_CONFIG_DIR', path: '/custom/qoder' }
    })
    expect(candidates).toEqual([
      { variable: 'QODER_CONFIG_DIR', path: '/custom/qoder' },
      { variable: 'QODER_CONFIG_DIR', path: join(homedir(), '.qoder') }
    ])
  })

  it('finds only a regular file inside the selected store and refuses traversal and outside paths', async () => {
    const root = await makeTempDir('orca-qoder-import-')
    const cwd = join(root, 'workspace')
    await mkdir(cwd)
    const store = join(root, 'account', 'projects')
    const file = join(store, 'workspace-bucket', 'qoder-session.jsonl')
    await writeJsonlFile(file, conversation('qoder-session', cwd))
    await writeJsonlFile(join(root, 'escaped.jsonl'), conversation('escaped', cwd))

    const find = (providerSessionId: string) =>
      QODER_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId,
        store,
        launchEnv: {},
        workspaceCwd: cwd
      })
    expect(await find('qoder-session')).toBe(file)
    expect(await find('../escaped')).toBeNull()
    expect(await find('..')).toBeNull()
    expect(await QODER_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath: file })).toBe(
      file
    )
    expect(
      await QODER_TRANSCRIPT_IMPORT.admitTranscriptPath({
        store,
        transcriptPath: join(root, 'escaped.jsonl')
      })
    ).toBeNull()
  })

  // Windows needs Developer Mode or elevation to create a symlink.
  it.skipIf(process.platform === 'win32')(
    'refuses a bucket symlinked to a folder outside the store',
    async () => {
      const root = await makeTempDir('orca-qoder-import-')
      const cwd = join(root, 'workspace')
      await mkdir(cwd)
      const store = join(root, 'account', 'projects')
      await writeJsonlFile(
        join(store, 'workspace-bucket', 'qoder-session.jsonl'),
        conversation('qoder-session', cwd)
      )
      const outsideDir = join(root, 'outside')
      await writeJsonlFile(
        join(outsideDir, 'linked-session.jsonl'),
        conversation('linked-session', cwd)
      )
      await symlink(outsideDir, join(store, 'linked-bucket'))

      expect(
        await QODER_TRANSCRIPT_IMPORT.findTranscript({
          providerSessionId: 'linked-session',
          store,
          launchEnv: {},
          workspaceCwd: cwd
        })
      ).toBeNull()
      expect(
        await QODER_TRANSCRIPT_IMPORT.admitTranscriptPath({
          store,
          transcriptPath: join(store, 'linked-bucket', 'linked-session.jsonl')
        })
      ).toBeNull()
    }
  )
})

describe('Qoder history import', () => {
  it('imports under Qoder identities and enforces provider identity and workspace folder', async () => {
    const root = await makeTempDir('orca-qoder-journal-')
    const cwd = join(root, 'workspace')
    const otherCwd = join(root, 'other-workspace')
    await mkdir(cwd)
    await mkdir(otherCwd)
    const store = join(root, 'account', 'projects')
    const file = join(store, 'workspace', 'qoder-session.jsonl')
    await writeJsonlFile(file, conversation('qoder-session', cwd))
    const source = {
      providerSessionId: 'qoder-session',
      workspaceCwd: cwd,
      conversationStore: store
    }

    const imported = await prepareLegacyTranscriptImport({
      agent: 'qoder',
      sessionId: 'qoder-session',
      options: { filePath: file, source }
    })
    if (!imported.ok) {
      throw new Error(imported.error)
    }
    expect(imported.items.map((item) => item.identity)).toEqual(
      ['prompt-id', 'thinking-id', 'reply-id', 'interrupt-id'].map((recordId) => ({
        provider: 'legacy',
        agent: 'qoder',
        sessionId: 'qoder-session',
        recordId
      }))
    )

    for (const mismatched of [
      { ...source, providerSessionId: 'another-session' },
      { ...source, workspaceCwd: otherCwd }
    ]) {
      const rejected = await prepareLegacyTranscriptImport({
        agent: 'qoder',
        sessionId: mismatched.providerSessionId,
        options: { filePath: file, source: mismatched }
      })
      expect(rejected.ok).toBe(false)
    }
  })

  it('imports a conversation whose cwd is recorded only in workspace-directories', async () => {
    const root = await makeTempDir('orca-qoder-journal-meta-')
    const cwd = join(root, 'workspace')
    await mkdir(cwd)
    const store = join(root, 'account', 'projects')
    const file = join(store, 'workspace', 'meta-session.jsonl')
    await writeJsonlFile(file, [
      { type: 'workspace-directories', directories: [cwd] },
      ...conversation('meta-session', cwd).map((record) => ({ ...record, cwd: undefined }))
    ])
    const imported = await prepareLegacyTranscriptImport({
      agent: 'qoder',
      sessionId: 'meta-session',
      options: {
        filePath: file,
        source: { providerSessionId: 'meta-session', workspaceCwd: cwd, conversationStore: store }
      }
    })
    expect(imported.ok).toBe(true)
  })

  it('rejects a file whose records name another session', async () => {
    const root = await makeTempDir('orca-qoder-journal-id-')
    const cwd = join(root, 'workspace')
    await mkdir(cwd)
    const file = join(root, 'projects', 'workspace', 'wanted.jsonl')
    await writeJsonlFile(file, conversation('another-session', cwd))
    const imported = await prepareLegacyTranscriptImport({
      agent: 'qoder',
      sessionId: 'wanted',
      options: { filePath: file }
    })
    expect(imported).toMatchObject({
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    })
  })
})
