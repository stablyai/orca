// Guards data-loss and identity invariants for Muse AI Vault adoption, deletion, and MSP handle fallback.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { validateAiVaultSessionDeleteTarget } from '../ai-vault/deletion/session-delete-target'
import { adoptedTranscriptSourceObserver } from '../native-chat/agent-session-journal/history-import/adopted-transcript-source'
import { buildMuseSessionOpenResult } from './msp/msp-session-lifecycle'
import { MUSE_TRANSCRIPT_IMPORT } from './muse-transcript-import'

const SESSION_ID = '019d8a10-0000-7000-8000-000000000001'
const SHARD = join('2026', '04', '14')

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-muse-vault-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('Muse AI Vault adoption, deletion, and handle replacement', () => {
  it('locates a UUIDv7 date-sharded transcript, rejects subagents, and validates retained_frame cwd', async () => {
    const store = join(root, 'muse', 'sessions')
    const sessionDir = join(store, SHARD, SESSION_ID)
    const workspace = join(root, 'repo')
    await mkdir(sessionDir, { recursive: true })
    await mkdir(workspace, { recursive: true })
    const transcript = join(sessionDir, 'session.jsonl')
    const wrappedLine = JSON.stringify({
      kind: 'retained_frame',
      children: [
        {
          record_json: JSON.stringify({
            session_id: SESSION_ID,
            payload_type: 'runtime.session.metadata',
            payload: { record: { workspace_root: workspace } }
          })
        }
      ]
    })
    await writeFile(transcript, `${wrappedLine}\n`)

    const found = await MUSE_TRANSCRIPT_IMPORT.findTranscript({
      providerSessionId: SESSION_ID,
      store,
      launchEnv: {},
      workspaceCwd: workspace
    })
    expect(found).toBe(transcript)

    expect(
      await MUSE_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath: transcript })
    ).toBe(transcript)
    const subagentFile = join(sessionDir, 'subagents', 'child', 'session.jsonl')
    await mkdir(join(sessionDir, 'subagents', 'child'), { recursive: true })
    await writeFile(subagentFile, `${wrappedLine}\n`)
    expect(
      await MUSE_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath: subagentFile })
    ).toBeNull()

    const observer = adoptedTranscriptSourceObserver({
      agent: 'muse',
      filePath: transcript,
      source: { providerSessionId: SESSION_ID, workspaceCwd: workspace },
      maxSourceBytes: 64 * 1024
    })
    expect(observer.observe(wrappedLine)).toBe(true)
    await expect(observer.validate()).resolves.toBeUndefined()

    const otherRepo = join(root, 'other-repo')
    await mkdir(otherRepo, { recursive: true })
    const wrongFolderObserver = adoptedTranscriptSourceObserver({
      agent: 'muse',
      filePath: transcript,
      source: { providerSessionId: SESSION_ID, workspaceCwd: otherRepo },
      maxSourceBytes: 64 * 1024
    })
    wrongFolderObserver.observe(wrappedLine)
    await expect(wrongFolderObserver.validate()).rejects.toThrow(/agent_session_identity_required/)
  })

  it('approves whole-directory deletion for a leaf Muse session and refuses date-shard parents', () => {
    const store = join(root, 'muse', 'sessions')
    const sessionDir = join(store, SHARD, SESSION_ID)
    const transcript = join(sessionDir, 'session.jsonl')

    const valid = validateAiVaultSessionDeleteTarget({
      agent: 'muse',
      filePath: transcript,
      executionHostId: 'local',
      rootOptions: { museSessionsDir: store }
    })
    expect(valid.allowed).toBe(true)
    if (valid.allowed) {
      expect(valid.removals).toEqual([{ path: sessionDir, kind: 'directory', roots: [store] }])
    }

    const shardFile = join(store, '2026', '04', '14', 'session.jsonl')
    const refusedShard = validateAiVaultSessionDeleteTarget({
      agent: 'muse',
      filePath: shardFile,
      executionHostId: 'local',
      rootOptions: { museSessionsDir: store }
    })
    expect(refusedShard).toEqual({
      allowed: false,
      agent: 'muse',
      reason: 'no-session-directory'
    })
  })

  it('records replaces on restore-failed fallback and rejects mismatched resumed session ids', () => {
    const previous = {
      linkId: 'adopted-1',
      handle: { transport: 'muse-msp', agent: 'muse' as const, nativeId: SESSION_ID },
      origin: 'adopted' as const,
      mintedAtFence: 1,
      observedAt: 100
    }
    const fallback = buildMuseSessionOpenResult({
      sessionId: '019d8a10-0000-7000-8000-000000000002',
      viewCursor: 'cur-1',
      newConversation: true,
      previous,
      resumeSessionId: SESSION_ID,
      fence: 2,
      model: undefined,
      effort: undefined,
      catalog: null,
      linkId: 'link-2',
      transport: 'muse-msp'
    })
    expect(fallback.link.origin).toBe('created')
    expect(fallback.link.replaces?.reason).toBe('restore-failed')

    expect(() =>
      buildMuseSessionOpenResult({
        sessionId: '019d8a10-0000-7000-8000-000000000099',
        viewCursor: 'cur-1',
        newConversation: false,
        previous,
        resumeSessionId: SESSION_ID,
        fence: 2,
        model: undefined,
        effort: undefined,
        catalog: null,
        linkId: 'link-3',
        transport: 'muse-msp'
      })
    ).toThrow(/different session id/i)
  })
})
