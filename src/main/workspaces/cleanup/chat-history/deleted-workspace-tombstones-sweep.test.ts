import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultDeletableAgent } from '../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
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
import { deleteAiVaultSessionsIfUnchanged } from '../../../ai-vault/deletion/session-delete-if-unchanged'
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

describe('deleted workspace tombstones', () => {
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
    const mkSet = (cwd: string, base: number, date = OLD_DATE) =>
      (['claude', 'codex', 'pi', 'cursor'] as const).map((a, i) =>
        createFixture(home, a, cwd, String(base + i), date)
      )
    const flatDeletedFixtures = mkSet(flatDeleted, 201)
    const movedOldFixtures = (['pi', 'cursor'] as const).map((a, i) =>
      createFixture(home, a, movedOld, String(210 + i))
    )
    const forgottenFixtures = (['pi', 'cursor'] as const).map((a, i) =>
      createFixture(home, a, flatForgotten, String(220 + i))
    )
    const recreatedFixtures = mkSet(recreatedWs, 230, afterRemoved)
    const fFolderPi = createFixture(home, 'pi', sharedFolder, '240')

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
          ...[...flatDeletedFixtures, ...movedOldFixtures, ...forgottenFixtures, fFolderPi].map(
            (f) => toRow(f)
          ),
          ...recreatedFixtures.map((f) => toRow(f, afterRemoved))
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

    // Flat deleted + moved priorPath deleted (incl. Cursor sidecars); forgotten, recreated and folder kept.
    expect(seenScopePaths).toContain(flatDeleted)
    expect(seenScopePaths).toContain(movedOld)
    expect(seenScopePaths).not.toContain(sharedFolder)
    const removed = [...flatDeletedFixtures, ...movedOldFixtures]
    const kept = [...forgottenFixtures, ...recreatedFixtures, fFolderPi]
    for (const [group, expectKept] of [
      [removed, false],
      [kept, true]
    ] as const) {
      for (const fx of group) {
        expect(existsSync(fx.filePath), fx.filePath).toBe(expectKept)
        if (fx.sidecarPath) {
          expect(existsSync(fx.sidecarPath), fx.sidecarPath).toBe(expectKept)
        }
      }
    }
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
