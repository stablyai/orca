import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_VAULT_DELETABLE_AGENTS,
  type AiVaultDeletableAgent
} from '../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  appendDeletedWorkspaceFolderTombstone,
  DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS,
  MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES,
  normalizeDeletedWorkspaceFolderTombstones,
  type DeletedWorkspaceFolderTombstone
} from '../../../../shared/workspace-cleanup/deleted-workspace-folder-tombstone'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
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
import { recordDeletedWorkspaceTombstoneFromLifecycle } from './deleted-workspace-tombstones'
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

  it('sweeps tombstoned flat, moved and folder workspaces while keeping forgotten, recreated, live and remote/WSL rows', async () => {
    const home = makeTempDir('orca-tombstones-')
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_DATA_HOME', join(home, '.local', 'share'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(home, '.config', 'orca'))
    mkdirSync(join(home, '.codex', 'thread-writer-locks'), { recursive: true })

    const repoPath = join(home, 'repos', 'app')
    const flatRoot = join(home, 'flat-workspaces')
    const flatDeleted = join(flatRoot, 'ws-flat-deleted')
    const flatForgotten = join(flatRoot, 'ws-flat-forgotten')
    const movedOld = join(flatRoot, 'ws-moved-old')
    const movedNew = join(flatRoot, 'ws-moved-new')
    const recreatedWs = join(flatRoot, 'ws-recreated')
    const sharedFolder = join(home, 'shared-folder')
    for (const d of [repoPath, flatRoot, sharedFolder]) {
      mkdirSync(d, { recursive: true })
    }

    let tombstones: DeletedWorkspaceFolderTombstone[] = []
    const store = partialRuntimeStore({
      getRepos: () => [
        { id: 'r1', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 }
      ],
      getFolderWorkspaces: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep only reads id and folderPath.
        [{ id: 'live-folder-id', folderPath: sharedFolder }] as ReturnType<
          NonNullable<ReturnType<typeof partialRuntimeStore>['getFolderWorkspaces']>
        >,
      getWorktreeMeta: (id) =>
        id === `r1::${movedNew}`
          ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only priorWorktreeIds/hostId are read.
            ({
              hostId: LOCAL_EXECUTION_HOST_ID,
              priorWorktreeIds: [`r1::${movedOld}`]
            } as ReturnType<ReturnType<typeof partialRuntimeStore>['getWorktreeMeta']>)
          : undefined,
      getDeletedWorkspaceFolders: () => tombstones,
      recordDeletedWorkspaceFolder: (entry, now) => {
        tombstones = appendDeletedWorkspaceFolderTombstone(tombstones, entry, now)
      },
      getSettings: () => ({
        workspaceDir: flatRoot,
        nestWorkspaces: false,
        deleteOrcaChatsWithWorkspace: true,
        deleteAgentTranscriptsWithWorkspace: true
      })
    })

    // Record flat, moved (with priorPaths from worktreeHostIdentity), recreated, and folder deletes.
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        { kind: 'removed', worktreeId: `r1::${flatDeleted}`, path: flatDeleted, hostId: 'local' },
        REMOVED_AT
      )
    ).toBe(true)
    const movedIdentity = worktreeHostIdentity(store, `r1::${movedNew}`, LOCAL_EXECUTION_HOST_ID)
    expect(movedIdentity.priorPaths).toEqual([movedOld])
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        { kind: 'removed', worktreeId: `r1::${movedNew}`, path: movedNew, ...movedIdentity },
        REMOVED_AT
      )
    ).toBe(true)
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        { kind: 'removed', worktreeId: `r1::${recreatedWs}`, path: recreatedWs, hostId: 'local' },
        REMOVED_AT
      )
    ).toBe(true)
    const deletedFolderKey = folderWorkspaceKey('deleted-folder-id')
    const liveFolderKey = folderWorkspaceKey('live-folder-id')
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        { kind: 'removed', worktreeId: deletedFolderKey, path: sharedFolder, hostId: 'local' },
        REMOVED_AT
      )
    ).toBe(true)
    // Remote SSH and WSL deletes are never tombstoned.
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        {
          kind: 'removed',
          worktreeId: 'r1::/remote/ws',
          path: '/remote/ws',
          hostId: 'ssh:box'
        },
        REMOVED_AT
      )
    ).toBe(false)
    expect(
      recordDeletedWorkspaceTombstoneFromLifecycle(
        store,
        {
          kind: 'removed',
          worktreeId: 'r1:://wsl.localhost/Ubuntu/ws',
          path: '\\\\wsl.localhost\\Ubuntu\\ws',
          hostId: 'local'
        },
        REMOVED_AT
      )
    ).toBe(false)

    const afterRemoved = new Date(REMOVED_AT + 60_000)
    const fFlatClaude = createFixture(home, 'claude', flatDeleted, '201')
    const fFlatCodex = createFixture(home, 'codex', flatDeleted, '202')
    const fFlatPi = createFixture(home, 'pi', flatDeleted, '203')
    const fMovedOldPi = createFixture(home, 'pi', movedOld, '204')
    const fForgottenPi = createFixture(home, 'pi', flatForgotten, '205')
    const fRecreatedClaude = createFixture(home, 'claude', recreatedWs, '206', afterRemoved)
    const fRecreatedCodex = createFixture(home, 'codex', recreatedWs, '207', afterRemoved)
    const fRecreatedPi = createFixture(home, 'pi', recreatedWs, '208', afterRemoved)
    const fFolderPi = createFixture(home, 'pi', sharedFolder, '209')

    const makeNative = (
      sessionId: string,
      workspaceKind: 'git-worktree' | 'folder',
      workspaceId: string,
      updatedAt = OLD_MS
    ): AgentSessionRecord =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep reads only these fields.
      ({
        sessionId,
        provider: 'codex',
        createdAt: updatedAt,
        updatedAt,
        lease: { unreconciled: false, claimStatus: 'released', handoffStage: null },
        location: { executionHostId: 'local', wslDistro: null, workspaceKind, workspaceId }
      }) as unknown as AgentSessionRecord

    const nativeChats = [
      makeNative('native-flat', 'git-worktree', `r1::${flatDeleted}`),
      makeNative('native-recreated', 'git-worktree', `r1::${recreatedWs}`, REMOVED_AT + 60_000),
      makeNative('native-folder-deleted', 'folder', deletedFolderKey),
      makeNative('native-folder-live', 'folder', liveFolderKey)
    ]
    const forgottenNativeIds: string[] = []
    const seenScopePaths: string[] = []
    const writerLocks = createCodexWriterLockSession()
    const codexKept = createCodexRolloutDeleteKeptCounts()
    const references = createCodexRolloutHistoryReferences(join(home, 'codex-refs.json'))
    const toRow = (f: AgentFixture, date = OLD_DATE) => ({
      ...f,
      modifiedAt: date.toISOString(),
      executionHostId: 'local' as const
    })

    const parts = await sweepDeletedWorkspaceChatHistory({
      store,
      now: NOW,
      codexKept,
      prepareTargets: (targets) =>
        prepareCodexRolloutWriterLocks(writerLocks, targets, async () => ({
          homes: [join(home, '.codex')]
        })),
      listSessions: async (scopePaths) => {
        seenScopePaths.push(...scopePaths)
        return [
          toRow(fFlatClaude),
          toRow(fFlatCodex),
          toRow(fFlatPi),
          toRow(fMovedOldPi),
          toRow(fForgottenPi),
          toRow(fRecreatedClaude, afterRemoved),
          toRow(fRecreatedCodex, afterRemoved),
          toRow(fRecreatedPi, afterRemoved),
          toRow(fFolderPi)
        ]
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
      listNativeChats: () => nativeChats,
      forgetNativeChats: async (chats, shouldForget) => {
        let deleted = 0
        for (const chat of chats) {
          if (await shouldForget(chat)) {
            forgottenNativeIds.push(chat.sessionId)
            deleted += 1
          }
        }
        return { deleted, failed: 0, freedBytes: 0 }
      },
      isEnabled: () => true,
      isOrcaChatsEnabled: () => true,
      onSummary: () => {}
    })

    // Flat deleted + moved priorPath deleted; forgotten, recreated (>removedAt), and folder path kept.
    expect(seenScopePaths).toContain(flatDeleted)
    expect(seenScopePaths).toContain(movedOld)
    expect(seenScopePaths).not.toContain(sharedFolder)
    expect(existsSync(fFlatClaude.filePath)).toBe(false)
    expect(existsSync(fFlatCodex.filePath)).toBe(false)
    expect(existsSync(fFlatPi.filePath)).toBe(false)
    expect(existsSync(fMovedOldPi.filePath)).toBe(false)
    expect(existsSync(fForgottenPi.filePath)).toBe(true)
    expect(existsSync(fRecreatedClaude.filePath)).toBe(true)
    expect(existsSync(fRecreatedCodex.filePath)).toBe(true)
    expect(existsSync(fRecreatedPi.filePath)).toBe(true)
    expect(existsSync(fFolderPi.filePath)).toBe(true)
    expect(forgottenNativeIds.sort()).toEqual(['native-flat', 'native-folder-deleted'])
    expect(parts.telemetry?.outcome).toBe('completed')

    // Retention invariant: cap at 500 and prune entries older than 30 days on write.
    let list: DeletedWorkspaceFolderTombstone[] = [
      {
        path: '/expired',
        worktreeId: 'r1::/expired',
        removedAt: NOW - DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS - 1
      }
    ]
    for (let i = 0; i < MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES + 10; i += 1) {
      list = appendDeletedWorkspaceFolderTombstone(
        list,
        { path: `/ws/${i}`, worktreeId: `r1::/ws/${i}`, removedAt: NOW - 1_000 + i },
        NOW
      )
    }
    expect(list).toHaveLength(MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES)
    expect(list.some((item) => item.worktreeId === 'r1::/expired')).toBe(false)
    expect(list[0]?.worktreeId).toBe('r1::/ws/10')

    // Regression checks for audit/perf-scan findings:
    // 1. Replay preserves existing priorPaths and original removedAt; Windows UNC/extended paths survive normalization.
    expect(
      normalizeDeletedWorkspaceFolderTombstones([
        { path: '\\\\server\\share\\gone', worktreeId: 'r1::unc', removedAt: REMOVED_AT },
        { path: '\\\\?\\C:\\work\\gone', worktreeId: 'r1::ext', removedAt: REMOVED_AT },
        { path: 'relative/path', worktreeId: 'r1::rel', removedAt: REMOVED_AT }
      ])?.map((entry) => entry.worktreeId)
    ).toEqual(['r1::unc', 'r1::ext'])
    const replayed = appendDeletedWorkspaceFolderTombstone(
      [
        {
          path: movedNew,
          priorPaths: [movedOld],
          worktreeId: `r1::${movedNew}`,
          removedAt: REMOVED_AT
        }
      ],
      { path: movedNew, worktreeId: `r1::${movedNew}`, removedAt: NOW },
      NOW,
      { preserveExisting: true }
    )
    expect(replayed).toEqual([
      {
        path: movedNew,
        priorPaths: [movedOld],
        worktreeId: `r1::${movedNew}`,
        removedAt: REMOVED_AT
      }
    ])

    // 2. Nested-parent tombstones do not multiply scopePaths when the parent is already scoped.
    const nestedRoot = join(home, 'nested-root')
    const nestedParent = join(nestedRoot, 'app')
    mkdirSync(nestedParent, { recursive: true })
    const nestedStore = partialRuntimeStore({
      getRepos: () => [
        { id: 'r1', path: repoPath, displayName: 'app', badgeColor: '', addedAt: 0 }
      ],
      getDeletedWorkspaceFolders: () =>
        Array.from({ length: 100 }, (_, i) => ({
          path: join(nestedParent, `gone-${i}`),
          worktreeId: `r1::${join(nestedParent, `gone-${i}`)}`,
          removedAt: REMOVED_AT
        })),
      getSettings: () => ({
        workspaceDir: nestedRoot,
        nestWorkspaces: true,
        deleteOrcaChatsWithWorkspace: false,
        deleteAgentTranscriptsWithWorkspace: true
      })
    })
    const nestedScopeSeen: string[] = []
    await sweepDeletedWorkspaceChatHistory({
      store: nestedStore,
      now: NOW,
      listSessions: async (scopePaths) => {
        nestedScopeSeen.push(...scopePaths)
        return []
      },
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      isEnabled: () => true,
      onSummary: () => {}
    })
    expect(nestedScopeSeen).toEqual([nestedParent])

    // 3. Folder-chat sweep caches listed workspace IDs across candidates when onStateWritten exists.
    let folderWorkspaceReads = 0
    const cachedStore = partialRuntimeStore({
      getRepos: () => [],
      getFolderWorkspaces: () => {
        folderWorkspaceReads += 1
        return []
      },
      onStateWritten: () => () => {},
      getDeletedWorkspaceFolders: () => [
        { path: sharedFolder, worktreeId: deletedFolderKey, removedAt: REMOVED_AT }
      ],
      getSettings: () => ({
        workspaceDir: flatRoot,
        nestWorkspaces: false,
        deleteOrcaChatsWithWorkspace: true,
        deleteAgentTranscriptsWithWorkspace: false
      })
    })
    await sweepDeletedWorkspaceChatHistory({
      store: cachedStore,
      now: NOW,
      listSessions: async () => [],
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      listNativeChats: () =>
        Array.from({ length: 10 }, (_, i) => makeNative(`nf-${i}`, 'folder', deletedFolderKey)),
      forgetNativeChats: async (chats, shouldForget) => {
        for (const c of chats) {
          await shouldForget(c)
        }
        return { deleted: chats.length, failed: 0, freedBytes: 0 }
      },
      isEnabled: () => false,
      isOrcaChatsEnabled: () => true,
      onSummary: () => {}
    })
    // 1 read in readListedFolders + 1 cached read across all 10 folder-chat candidates.
    expect(folderWorkspaceReads).toBe(2)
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
