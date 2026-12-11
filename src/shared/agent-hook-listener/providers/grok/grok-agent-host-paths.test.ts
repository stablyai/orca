import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findGrokAgentHostTranscriptBySessionId,
  getCachedGrokAgentHostTranscriptBySessionId,
  resolveGrokAgentHostTranscriptPathSync
} from './grok-agent-host-paths'
import { admitLegacyAgentStatus, createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { hasFullAgentSessionContext } from '../../../agent-session/conversation-context/agent-session-continuation'
import { grokEncodedCwdDirName, GROK_CHAT_HISTORY_FILE } from './grok-session-paths'
import { makePaneKey } from '../../../workspace-layout/stable-pane-id'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-grok-agent-host-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('grok-agent-host-paths', () => {
  it('finds Grok 2.0 agent-host transcripts by session ID and caches the hit', async () => {
    const grokHome = makeTempDir()
    const projectsDir = join(grokHome, 'agent-host', 'projects')
    const sessionId = 'd491888e-0acf-4a94-a97e-58bbbe73fdc6'
    const transcriptDir = join(
      projectsDir,
      'Users-yohan-orca-workspaces-orca-ci-run',
      'agent-transcripts',
      sessionId
    )
    mkdirSync(transcriptDir, { recursive: true })
    const transcriptPath = join(transcriptDir, `${sessionId}.jsonl`)
    writeFileSync(
      transcriptPath,
      '{"role":"user","message":{"content":[{"type":"text","text":"hi"}]}}\n'
    )

    expect(await findGrokAgentHostTranscriptBySessionId(projectsDir, sessionId)).toBe(
      transcriptPath
    )
    expect(getCachedGrokAgentHostTranscriptBySessionId(projectsDir, sessionId)).toBe(transcriptPath)
  })

  it.skipIf(process.platform === 'win32')('rejects symlinked transcript files', async () => {
    const grokHome = makeTempDir()
    const projectsDir = join(grokHome, 'agent-host', 'projects')
    const sessionId = '33333333-4444-4555-8666-777777777777'
    const outsideFile = join(grokHome, 'secret.jsonl')
    writeFileSync(outsideFile, '{"role":"user","message":{"content":"secret"}}\n')

    const v2Dir = join(projectsDir, 'Users-yohan-sym', 'agent-transcripts', sessionId)
    mkdirSync(v2Dir, { recursive: true })
    symlinkSync(outsideFile, join(v2Dir, `${sessionId}.jsonl`))
    expect(await findGrokAgentHostTranscriptBySessionId(projectsDir, sessionId)).toBeNull()
    expect(
      resolveGrokAgentHostTranscriptPathSync({
        sessionId,
        cwd: '/Users/yohan/sym',
        projectsDir
      })
    ).toBeNull()
  })

  it('resolves Grok 2.0 agent-host transcripts synchronously by cwd slug and attaches transcriptPath on hook normalization', () => {
    const grokHome = makeTempDir()
    const projectsDir = join(grokHome, 'agent-host', 'projects')
    const cwd = '/Users/yohan/orca/workspaces/orca-ci-run'
    const sessionId = '44444444-5555-4666-8777-888888888888'
    const transcriptDir = join(
      projectsDir,
      'Users-yohan-orca-workspaces-orca-ci-run',
      'agent-transcripts',
      sessionId
    )
    mkdirSync(transcriptDir, { recursive: true })
    const transcriptPath = join(transcriptDir, `${sessionId}.jsonl`)
    writeFileSync(
      transcriptPath,
      '{"role":"assistant","message":{"content":[{"type":"text","text":"done"}]}}\n'
    )

    expect(resolveGrokAgentHostTranscriptPathSync({ sessionId, cwd, projectsDir })).toBe(
      transcriptPath
    )

    const state = createHookListenerState()
    const stop = normalizeHookPayload(
      state,
      'grok',
      {
        paneKey: makePaneKey('tab-1', '11111111-2222-4333-8444-555555555551'),
        env: 'test',
        grokHome,
        payload: JSON.stringify({
          hook_event_name: 'Stop',
          sessionId,
          cwd,
          lastAssistantMessage: 'done'
        })
      },
      'test'
    )
    expect(stop?.providerSession?.transcriptPath).toBe(transcriptPath)
    expect(
      hasFullAgentSessionContext({
        sourceAgent: 'grok',
        capturedText: '',
        transcriptPath: stop?.providerSession?.transcriptPath
      })
    ).toBe(true)

    if (stop) {
      admitLegacyAgentStatus(state, 'main-status-update', stop, {
        kind: 'current-producer',
        servingReadiness: { servingReady: true }
      })
    }
    const followUp = normalizeHookPayload(
      state,
      'grok',
      {
        paneKey: makePaneKey('tab-1', '11111111-2222-4333-8444-555555555551'),
        env: 'test',
        grokHome,
        payload: JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          sessionId,
          prompt: 'next'
        })
      },
      'test'
    )
    expect(followUp?.providerSession?.transcriptPath).toBe(transcriptPath)
  })

  it('attaches explicit or legacy Grok chat_history.jsonl transcriptPath on hook normalization', () => {
    const grokHome = makeTempDir()
    const cwd = '/Users/yohan/repo'
    const sessionId = '55555555-6666-4777-8888-999999999999'
    const encoded = grokEncodedCwdDirName(cwd)
    expect(encoded).toBeTruthy()
    const legacyDir = join(grokHome, 'sessions', encoded!, sessionId)
    mkdirSync(legacyDir, { recursive: true })
    const legacyPath = join(legacyDir, GROK_CHAT_HISTORY_FILE)
    writeFileSync(legacyPath, '{"role":"assistant","content":"hi"}\n')

    const state = createHookListenerState()
    const legacyStop = normalizeHookPayload(
      state,
      'grok',
      {
        paneKey: makePaneKey('tab-2', '11111111-2222-4333-8444-555555555552'),
        env: 'test',
        grokHome,
        payload: JSON.stringify({
          hook_event_name: 'Stop',
          sessionId,
          cwd,
          lastAssistantMessage: 'hi'
        })
      },
      'test'
    )
    expect(legacyStop?.providerSession?.transcriptPath).toBe(legacyPath)

    const explicitPath = join(grokHome, 'explicit.jsonl')
    const explicitStop = normalizeHookPayload(
      state,
      'grok',
      {
        paneKey: makePaneKey('tab-3', '11111111-2222-4333-8444-555555555553'),
        env: 'test',
        payload: JSON.stringify({
          hook_event_name: 'Stop',
          sessionId: '66666666-7777-4888-8999-aaaaaaaaaaaa',
          transcriptPath: explicitPath,
          lastAssistantMessage: 'hi'
        })
      },
      'test'
    )
    expect(explicitStop?.providerSession?.transcriptPath).toBe(explicitPath)
  })
})
