import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_VAULT_DELETABLE_AGENTS,
  type AiVaultDeletableAgent
} from '../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { deleteHostAiVaultSessionsPermanently } from '../../../ai-vault/deletion/host-session-delete'
import { deleteHostOpenCodeSession } from '../../../ai-vault/deletion/opencode-session-delete'
import { deleteAiVaultSessionsIfUnchanged } from '../../../ai-vault/deletion/session-delete-if-unchanged'
import { snapshotRemovals } from '../../../ai-vault/deletion/session-delete-unchanged-snapshot'
import { listSessionsInScope } from './deleted-workspace-other-agents'
import { isSafeCleanupPath } from './folder-presence'
import { refreshCleanupMappedDrives } from './cleanup-mapped-drive-refresh'
import * as sessionDeleteCommand from '../../../ai-vault/deletion/session-delete-command'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently
} from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { createCodexRolloutHistoryReferences } from '../../../codex/history/cleanup/codex-rollout-history-references'
import {
  createCodexWriterLockSession,
  prepareCodexRolloutWriterLocks
} from '../../../codex/history/cleanup/codex-rollout-writer-lock'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { goneFolderKey, goneFolderOf } from './deleted-workspace-folders'
import {
  sweepDeletedWorkspaceChatHistory,
  type ChatHistoryTarget
} from './deleted-workspace-chat-history'
import { buildSplitTranscriptResult } from './chat-history-cleanup-telemetry-builder'

const tempDirs: string[] = []
const NOW = Date.parse('2026-02-01T12:00:00.000Z')
const OLD_MS = NOW - 3 * 3600_000
const OLD_DATE = new Date(OLD_MS)
const OLD_ISO = OLD_DATE.toISOString()
const REMOVED_AT = NOW - 2 * 3600_000

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
const writeOld = (path: string, body: string, date = OLD_DATE): string => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
  utimesSync(path, date, date)
  return path
}
const enc = (p: string) => p.replace(/[/.]/g, '-')

type AgentFixture = {
  agent: AiVaultDeletableAgent
  sessionId: string
  filePath: string
  cwd: string
  sidecarPath?: string
}

function createFixture(
  home: string,
  agent: AiVaultDeletableAgent,
  cwd: string,
  tag: string,
  date = OLD_DATE
): AgentFixture {
  const iso = date.toISOString()
  const e = enc(cwd)
  const uuid = `11111111-1111-4111-8111-${tag.padStart(12, '0').slice(0, 12)}`
  const id = `${agent}-${tag}`
  const j = JSON.stringify
  const p = (rel: string, body: string) => writeOld(join(home, rel), body, date)
  const f = (rel: string, body: string, sid = id): AgentFixture => ({
    agent,
    sessionId: sid,
    cwd,
    filePath: p(rel, body)
  })
  const sesRow = `{"type":"session","id":"${id}","cwd":${j(cwd)},"timestamp":"${iso}"}\n`
  const usrRow = `{"type":"user","cwd":${j(cwd)},"sessionId":"${uuid}","uuid":"u1","timestamp":"${iso}","message":{"role":"user","content":"hi"}}\n`
  switch (agent) {
    case 'claude':
      return f(`.claude/projects/${e}/${uuid}.jsonl`, usrRow, uuid)
    case 'codex':
      return f(
        `.codex/sessions/2026/11/01/rollout-2026-11-01T10-00-00-${uuid}.jsonl`,
        `{"type":"session_meta","timestamp":"${iso}","payload":{"id":"${uuid}","timestamp":"${iso}","cwd":${j(cwd)}}}\n{"type":"turn_context","timestamp":"${iso}","payload":{"cwd":${j(cwd)}}}\n`,
        uuid
      )
    case 'antigravity':
      p(`.gemini/antigravity-acp/conversations/${id}.meta`, `{"cwd":${j(cwd)}}`)
      return f(
        `.gemini/antigravity-acp/brain/${id}/.system_generated/logs/transcript.jsonl`,
        `{"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"${iso}","content":"<USER_REQUEST>hi</USER_REQUEST>"}\n`
      )
    case 'gemini':
      return f(
        `.gemini/tmp/p-${tag}/chats/session-2026-11-01T10-00-${id}.json`,
        j({
          sessionId: id,
          projectHash: `p-${tag}`,
          startTime: iso,
          lastUpdated: iso,
          messages: [
            {
              id: 'm0',
              type: 'user',
              timestamp: iso,
              content: [
                {
                  text: `<session_context>\n**Workspace Directories:**\n  - ${cwd}\n</session_context>`
                }
              ]
            }
          ]
        })
      )
    case 'copilot':
      return f(
        `.copilot/session-state/${id}/events.jsonl`,
        `{"type":"session.start","timestamp":"${iso}","data":{"sessionId":"${id}","context":{"cwd":${j(cwd)}}}}\n`
      )
    case 'cursor': {
      const sidecarPath = p(`.cursor/chats/ws-hash/${id}/meta.json`, j({ cwd }))
      return {
        ...f(
          `.cursor/projects/${e}/agent-transcripts/${id}/${id}.jsonl`,
          `{"role":"user","timestamp":"${iso}","content":"hi"}\n`
        ),
        sidecarPath
      }
    }
    case 'devin':
      return f(
        `.local/share/devin/cli/transcripts/${id}.json`,
        `{"session_id":"${id}","working_directory":${j(cwd)},"steps":[{"role":"user","content":"hi"}]}`
      )
    case 'openclaw':
      return f(`.openclaw/agents/main/sessions/${id}.jsonl`, sesRow)
    case 'droid':
      return f(
        `.factory/sessions/${id}.jsonl`,
        `{"type":"session_start","id":"${id}","cwd":${j(cwd)},"timestamp":"${iso}"}\n`
      )
    case 'pi':
      return f(`.pi/agent/sessions/--${tag}--/${id}.jsonl`, sesRow)
    case 'omp':
      return f(`.omp/agent/sessions/--${tag}--/${id}.jsonl`, sesRow)
    case 'codebuddy':
      return f(`.codebuddy/projects/${e}/${id}.jsonl`, usrRow)
    case 'rovo':
      return f(
        `.rovodev/sessions/${id}/metadata.json`,
        `{"title":"hi","workspace_path":${j(cwd)},"created_at":"${iso}","updated_at":"${iso}"}`
      )
    case 'grok':
      return f(
        `.grok/sessions/${id}/summary.json`,
        `{"info":{"id":"${id}","cwd":${j(cwd)}},"created_at":"${iso}","updated_at":"${iso}"}`
      )
    case 'cline':
      return f(
        `.cline/data/sessions/${id}/${id}.json`,
        `{"cwd":${j(cwd)},"created_at":"${iso}","updated_at":"${iso}"}`
      )
    case 'opencode2':
      return {
        agent,
        sessionId: `ses_${tag}`,
        cwd,
        filePath: `${p('.local/share/opencode/opencode.db', '')}#ses_${tag}`
      }
  }
}

const rootOptionsFor = (home: string) => ({
  antigravityChatBrainDir: join(home, '.gemini', 'antigravity-acp', 'brain'),
  geminiSessionsDir: join(home, '.gemini', 'tmp'),
  copilotSessionsDir: join(home, '.copilot', 'session-state'),
  cursorProjectsDir: join(home, '.cursor', 'projects'),
  devinTranscriptsDir: join(home, '.local', 'share', 'devin', 'cli', 'transcripts'),
  openclawStateDir: join(home, '.openclaw'),
  droidSessionsDir: join(home, '.factory', 'sessions'),
  piSessionsDir: join(home, '.pi', 'agent', 'sessions'),
  ompSessionsDir: join(home, '.omp', 'agent', 'sessions'),
  codebuddyProjectsDir: join(home, '.codebuddy', 'projects'),
  rovoSessionsDir: join(home, '.rovodev', 'sessions'),
  grokSessionsDir: join(home, '.grok', 'sessions'),
  clineSessionsDir: join(home, '.cline', 'data', 'sessions')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('deleted-workspace chat history sweep for every deletable agent', () => {
  it('deletes every AI_VAULT_DELETABLE_AGENTS agent in a tombstoned workspace and respects Q1, live, outside, changed, removedAt and sleeping guards', async () => {
    const home = makeTempDir('orca-all-agents-')
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_DATA_HOME', join(home, '.local', 'share'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(home, '.config', 'orca'))
    mkdirSync(join(home, '.codex', 'thread-writer-locks'), { recursive: true })

    const repoPath = join(home, 'repos', 'app')
    const workspaces = join(home, 'workspaces')
    const tombstonedWs = join(workspaces, 'app', 'ws-tombstoned')
    const legacyWs = join(workspaces, 'app', 'ws-legacy')
    const liveWs = join(workspaces, 'app', 'ws-live')
    const outsideDir = join(home, 'outside-project')
    for (const d of [repoPath, liveWs, outsideDir, join(workspaces, 'app')]) {
      mkdirSync(d, { recursive: true })
    }

    const tombstonedKey = goneFolderKey((await goneFolderOf(tombstonedWs))!)
    const deletedOpenCodeIds = new Set<string>()
    vi.spyOn(sessionDeleteCommand, 'deleteOpenCodeSessionWithCli').mockImplementation(
      async ({ sessionId }) => {
        deletedOpenCodeIds.add(sessionId)
        return { outcome: 'deleted' }
      }
    )
    const fixtures: { bucket: string; fixture: AgentFixture }[] = []
    let counter = 1
    for (const [bucket, cwd] of [
      ['tombstoned', tombstonedWs],
      ['legacy', legacyWs],
      ['live', liveWs],
      ['outside', outsideDir]
    ] as const) {
      for (const agent of AI_VAULT_DELETABLE_AGENTS) {
        if (agent === 'opencode2') {
          continue
        }
        const fixture = createFixture(home, agent, cwd, String(counter++))
        fixtures.push({ bucket, fixture })
      }
    }
    const changedFixture = createFixture(home, 'pi', tombstonedWs, '9001')
    const afterRemovedDate = new Date(REMOVED_AT + 60_000)
    const afterRemovedFixture = createFixture(home, 'pi', tombstonedWs, '9002', afterRemovedDate)
    const sleepingFixture = createFixture(home, 'gemini', tombstonedWs, '9003')

    const liveWorktreeId = `r1::${liveWs}`
    const store = partialRuntimeStore({
      getRepos: () => [
        { id: 'r1', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 }
      ],
      getAllWorktreeMeta: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep only reads worktree IDs.
        ({ [liveWorktreeId]: { displayName: 'ws-live' } }) as ReturnType<
          ReturnType<typeof partialRuntimeStore>['getAllWorktreeMeta']
        >,
      getWorkspaceSession: (hostId) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep only reads sleepingAgentSessionsByPaneKey.
        (hostId === LOCAL_EXECUTION_HOST_ID
          ? {
              sleepingAgentSessionsByPaneKey: {
                p1: {
                  paneKey: 'p1',
                  worktreeId: liveWorktreeId,
                  agent: 'gemini',
                  providerSession: { key: 'session_id', id: sleepingFixture.sessionId },
                  prompt: '',
                  state: 'waiting',
                  capturedAt: OLD_MS,
                  updatedAt: OLD_MS
                }
              }
            }
          : {}) as unknown as ReturnType<
          NonNullable<ReturnType<typeof partialRuntimeStore>['getWorkspaceSession']>
        >,
      getSettings: () => ({
        workspaceDir: workspaces,
        nestWorkspaces: true,
        deleteOrcaChatsWithWorkspace: false,
        deleteAgentTranscriptsWithWorkspace: true
      })
    })

    const writerLocks = createCodexWriterLockSession()
    const codexKept = createCodexRolloutDeleteKeptCounts()
    const references = createCodexRolloutHistoryReferences(join(home, 'codex-refs.json'))
    const toRow = (f: AgentFixture, modifiedAt = OLD_ISO) => ({
      ...f,
      modifiedAt,
      executionHostId: 'local' as const
    })
    const listedSessions = [
      ...fixtures.map(({ fixture }) => toRow(fixture)),
      toRow(changedFixture),
      toRow(afterRemovedFixture, afterRemovedDate.toISOString()),
      toRow(sleepingFixture)
    ]

    const parts = await sweepDeletedWorkspaceChatHistory({
      store,
      now: NOW,
      codexKept,
      tombstones: new Map([[tombstonedKey, REMOVED_AT]]),
      prepareTargets: (targets) =>
        prepareCodexRolloutWriterLocks(writerLocks, targets, async () => ({
          homes: [join(home, '.codex')]
        })),
      listSessions: async () => {
        const bumped = new Date(OLD_MS + 5_000)
        utimesSync(changedFixture.filePath, bumped, bumped)
        return listedSessions
      },
      deleteSessions: async (targets, shouldDelete, stillGone) => {
        const claude = targets.filter((t: ChatHistoryTarget) => t.agent !== 'codex')
        const codex = targets.filter((t: ChatHistoryTarget) => t.agent === 'codex')
        const swept =
          claude.length > 0
            ? await deleteHostAiVaultSessionsPermanently(claude, shouldDelete)
            : { deleted: 0, failed: 0, freedBytes: 0 }
        const rollouts =
          codex.length > 0
            ? await deleteCodexRolloutsPermanently(
                codex,
                shouldDelete,
                async () => ({ homes: [join(home, '.codex')], protectedRoots: [] }),
                references,
                stillGone,
                { referenceScope: 'backfill', writerLocks, kept: codexKept }
              )
            : { deleted: 0, failed: 0, freedBytes: 0 }
        return buildSplitTranscriptResult(claude.length, swept, codex.length, rollouts)
      },
      deleteOtherAgentSessions: (req, sig) =>
        deleteAiVaultSessionsIfUnchanged({ ...req, rootOptions: rootOptionsFor(home) }, sig),
      isEnabled: () => true,
      onSummary: () => {}
    })

    for (const { bucket, fixture } of fixtures) {
      const expectKept =
        bucket === 'tombstoned'
          ? false
          : bucket === 'legacy'
            ? fixture.agent !== 'claude' && fixture.agent !== 'codex'
            : true
      expect(existsSync(fixture.filePath), `${bucket}:${fixture.agent}`).toBe(expectKept)
      if (fixture.sidecarPath) {
        expect(existsSync(fixture.sidecarPath), `${bucket}:${fixture.agent}:sidecar`).toBe(
          expectKept
        )
      }
    }
    expect(existsSync(changedFixture.filePath)).toBe(true)
    expect(existsSync(afterRemovedFixture.filePath)).toBe(true)
    expect(existsSync(sleepingFixture.filePath)).toBe(true)
    expect(parts.telemetry?.agents.otherAgents.deleted).toBe(AI_VAULT_DELETABLE_AGENTS.length - 3)
    expect(parts.telemetry?.agents.otherAgents.failed).toBe(0)

    const ocFixture = createFixture(home, 'opencode2', tombstonedWs, 'oc2')
    const ocResult = await deleteHostAiVaultSessionsPermanently([
      { agent: 'opencode2', filePath: ocFixture.filePath, sessionId: ocFixture.sessionId }
    ])
    expect(ocResult).toMatchObject({ deleted: 1, failed: 0 })
    expect(deletedOpenCodeIds.has(ocFixture.sessionId)).toBe(true)

    // Regression checks: listSessionsInScope keeps distinct opencode2 rows & strips previewMessages,
    // and deleteHostOpenCodeSession respects an already-aborted signal.
    const dbPath = join(home, '.local', 'share', 'opencode', 'opencode.db')
    const scoped = await listSessionsInScope(
      async () => [
        Object.assign(
          {
            agent: 'opencode2' as const,
            filePath: dbPath,
            sessionId: 'ses_a',
            cwd: tombstonedWs,
            modifiedAt: OLD_ISO,
            executionHostId: 'local' as const
          },
          { previewMessages: [{ role: 'user', text: 'drop-me', timestamp: null }] }
        ),
        {
          agent: 'opencode2' as const,
          filePath: dbPath,
          sessionId: 'ses_b',
          cwd: tombstonedWs,
          modifiedAt: OLD_ISO,
          executionHostId: 'local' as const
        }
      ],
      [workspaces]
    )
    expect(scoped.map((s) => s.sessionId)).toEqual(['ses_a', 'ses_b'])
    expect('previewMessages' in scoped[0]!).toBe(false)

    const aborted = new AbortController()
    aborted.abort()
    await expect(
      deleteHostOpenCodeSession({
        agent: 'opencode2',
        filePath: ocFixture.filePath,
        sessionId: ocFixture.sessionId,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslHomeDirs: [],
        signal: aborted.signal
      })
    ).rejects.toThrow()

    // Regression check: snapshotRemovals rejects directories exceeding COMPANION_FILE_LIMIT before queueing.
    const wideDir = join(home, 'wide-dir')
    mkdirSync(wideDir, { recursive: true })
    for (let i = 0; i < 2_005; i += 1) {
      mkdirSync(join(wideDir, `d${i}`))
    }
    expect(await snapshotRemovals([{ path: wideDir, kind: 'directory', roots: [home] }])).toBeNull()
  })

  it('recovers when helper-process delete rejects mid-sweep and stops at maxDeletes group boundary', async () => {
    const home = makeTempDir('orca-agent-recovery-')
    vi.stubEnv('HOME', home)
    const repoPath = join(home, 'repos', 'app')
    const workspaces = join(home, 'workspaces')
    const [wsA, wsB, wsC] = ['ws-a', 'ws-b', 'ws-c'].map((n) => join(workspaces, 'app', n))
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(join(workspaces, 'app'), { recursive: true })

    const [keyA, keyB, keyC] = await Promise.all(
      [wsA, wsB, wsC].map(async (w) => goneFolderKey((await goneFolderOf(w))!))
    )
    const [fA, fB, fC] = [wsA, wsB, wsC].map((w, i) =>
      createFixture(home, 'pi', w, String(101 + i))
    )
    const store = partialRuntimeStore({
      getRepos: () => [
        { id: 'r1', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 }
      ],
      getSettings: () => ({
        workspaceDir: workspaces,
        nestWorkspaces: true,
        deleteOrcaChatsWithWorkspace: false,
        deleteAgentTranscriptsWithWorkspace: true
      })
    })

    let calls = 0
    const parts = await sweepDeletedWorkspaceChatHistory({
      store,
      now: NOW,
      maxDeletes: 1,
      tombstones: new Map([
        [keyA, REMOVED_AT],
        [keyB, REMOVED_AT],
        [keyC, REMOVED_AT]
      ]),
      listSessions: async () =>
        [fA, fB, fC].map((f) => ({ ...f, modifiedAt: OLD_ISO, executionHostId: 'local' as const })),
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      deleteOtherAgentSessions: async (req, sig) => {
        if (++calls === 1) {
          throw new Error('AI Vault service exited unexpectedly (signal SIGKILL).')
        }
        return deleteAiVaultSessionsIfUnchanged({ ...req, rootOptions: rootOptionsFor(home) }, sig)
      },
      isEnabled: () => true,
      onSummary: () => {}
    })

    expect([existsSync(fA.filePath), existsSync(fB.filePath), existsSync(fC.filePath)]).toEqual([
      true,
      false,
      true
    ])
    expect(parts.transcripts).toMatchObject({ deleted: 1, failed: 1 })
    expect(parts.resumeAfter).toBe(keyB)
    expect(parts.telemetry?.outcome).toBe('budget_resumed')
  })
})

it('keeps WSL and unknown drive paths without probing them', async () => {
  expect(isSafeCleanupPath(String.raw`C:\work`, [])).toBe(true)
  expect(isSafeCleanupPath(String.raw`Z:\work`, [])).toBe(false)
  const snapshot = await import('../../../ai-vault/deletion/session-delete-unchanged-snapshot')
  const probe = vi.spyOn(snapshot, 'statFileBigInt')
  try {
    const result = await deleteAiVaultSessionsIfUnchanged({
      now: NOW,
      targets: [String.raw`\\wsl.localhost\Ubuntu\gone`, String.raw`Z:\gone`].map((cwd) => ({
        agent: 'cursor' as const,
        filePath: '/never-probe',
        cwd,
        sessionId: 'session',
        listedModifiedAt: OLD_ISO,
        folderKey: 'gone'
      }))
    })
    expect(result.kept.unreadable).toBe(2)
    expect(result.deleted).toBe(0)
    expect(probe).not.toHaveBeenCalled()
  } finally {
    probe.mockRestore()
  }
})

it('refreshes each non-system drive once before classifying cleanup paths', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const answers = [{ letter: 'D', share: null, at: NOW - 360_000, lookup: 'read' as const }]
  const refresh = vi.fn(async () => {
    answers[0].at = NOW
    return true
  })
  expect(isSafeCleanupPath('D:\\old', answers)).toBe(false)
  await refreshCleanupMappedDrives(['D:\\old', 'd:\\other', 'C:\\system'], refresh)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(isSafeCleanupPath('D:\\old', answers)).toBe(true)
  vi.useRealTimers()
})
