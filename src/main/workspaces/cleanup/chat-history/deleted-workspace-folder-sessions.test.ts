import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  appendDeletedWorkspaceFolderTombstone,
  MAX_DELETED_WORKSPACE_CAPTURED_SESSIONS,
  normalizeCapturedDeletedWorkspaceSessions,
  type DeletedWorkspaceFolderTombstone
} from '../../../../shared/workspace-cleanup/deleted-workspace-folder-tombstone'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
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
import { buildSplitTranscriptResult } from './chat-history-cleanup-telemetry-builder'
import {
  sweepDeletedWorkspaceChatHistory,
  type ChatHistoryTarget
} from './deleted-workspace-chat-history'
import {
  isCwdInsideExistingFolder,
  recordDeletedWorkspaceTombstoneFromLifecycle
} from './deleted-workspace-tombstones'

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

function makeFixture(
  home: string,
  agent: 'claude' | 'codex' | 'pi' | 'cursor',
  cwd: string,
  tag: string,
  date = OLD_DATE
): {
  agent: 'claude' | 'codex' | 'pi' | 'cursor'
  sessionId: string
  cwd: string
  filePath: string
  sidecarPath?: string
} {
  const iso = date.toISOString()
  const uuid = `22222222-2222-4222-8222-${tag.padStart(12, '0').slice(0, 12)}`
  const id = `${agent}-${tag}`
  const j = JSON.stringify
  if (agent === 'claude') {
    return {
      agent,
      sessionId: uuid,
      cwd,
      filePath: writeOld(
        join(home, `.claude/projects/${enc(cwd)}/${uuid}.jsonl`),
        `{"type":"user","cwd":${j(cwd)},"sessionId":"${uuid}","uuid":"u1","timestamp":"${iso}","message":{"role":"user","content":"hi"}}\n`,
        date
      )
    }
  }
  if (agent === 'codex') {
    return {
      agent,
      sessionId: uuid,
      cwd,
      filePath: writeOld(
        join(home, `.codex/sessions/2026/11/01/rollout-2026-11-01T10-00-00-${uuid}.jsonl`),
        `{"type":"session_meta","timestamp":"${iso}","payload":{"id":"${uuid}","timestamp":"${iso}","cwd":${j(cwd)}}}\n{"type":"turn_context","timestamp":"${iso}","payload":{"cwd":${j(cwd)}}}\n`,
        date
      )
    }
  }
  if (agent === 'cursor') {
    return {
      agent,
      sessionId: id,
      cwd,
      sidecarPath: writeOld(join(home, `.cursor/chats/ws-hash/${id}/meta.json`), j({ cwd }), date),
      filePath: writeOld(
        join(home, `.cursor/projects/${enc(cwd)}/agent-transcripts/${id}/${id}.jsonl`),
        `{"role":"user","timestamp":"${iso}","content":"hi"}\n`,
        date
      )
    }
  }
  return {
    agent,
    sessionId: id,
    cwd,
    filePath: writeOld(
      join(home, `.pi/agent/sessions/--${tag}--/${id}.jsonl`),
      `{"type":"session","id":"${id}","cwd":${j(cwd)},"timestamp":"${iso}"}\n`,
      date
    )
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('deleted folder-workspace captured terminal-agent session cleanup', () => {
  it('deletes captured sessions while keeping sibling, outside, post-removal and live-claimed sessions, and caps captures at 200', async () => {
    const home = makeTempDir('orca-folder-sessions-')
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_DATA_HOME', join(home, '.local', 'share'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(home, '.config', 'orca'))
    mkdirSync(join(home, '.codex', 'thread-writer-locks'), { recursive: true })

    const sharedFolder = join(home, 'shared-folder')
    const outsideDir = join(home, 'outside-folder')
    mkdirSync(sharedFolder, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    const deletedFolderKey = folderWorkspaceKey('deleted-folder-1')
    const liveFolderKey = folderWorkspaceKey('live-folder-1')

    const fCapClaude = makeFixture(home, 'claude', sharedFolder, '301')
    const fCapCodex = makeFixture(home, 'codex', sharedFolder, '302')
    const fCapPi = makeFixture(home, 'pi', sharedFolder, '303')
    const fCapCursor = makeFixture(home, 'cursor', sharedFolder, '312')
    const fSiblingPi = makeFixture(home, 'pi', sharedFolder, '304')
    const fSiblingCursor = makeFixture(home, 'cursor', sharedFolder, '313')
    const fOutsidePi = makeFixture(home, 'pi', outsideDir, '305')
    const afterRemoved = new Date(REMOVED_AT + 60_000)
    const fAfterRemovedPi = makeFixture(home, 'pi', sharedFolder, '306', afterRemoved)
    const fLiveClaimedPi = makeFixture(home, 'pi', sharedFolder, '307')
    const fLiveClaimedCodex = makeFixture(home, 'codex', sharedFolder, '308')
    const fClaudeRecentSub = makeFixture(home, 'claude', sharedFolder, '309')
    // Companion subagent transcript written after removedAt protects the parent Claude session.
    writeOld(
      join(
        dirname(fClaudeRecentSub.filePath),
        fClaudeRecentSub.sessionId,
        'subagents',
        'agent-sub.jsonl'
      ),
      `{"type":"user","cwd":${JSON.stringify(sharedFolder)},"timestamp":"${afterRemoved.toISOString()}"}\n`,
      afterRemoved
    )
    const traversalCwd = join(sharedFolder, '..', 'outside-folder')
    const fTraversalPi = makeFixture(home, 'pi', traversalCwd, '310')
    const outwardLink = join(sharedFolder, 'outward-link')
    symlinkSync(outsideDir, outwardLink)
    const fOutwardLinkPi = makeFixture(home, 'pi', outwardLink, '311')

    let tombstones: DeletedWorkspaceFolderTombstone[] = []
    const store = partialRuntimeStore({
      getRepos: () => [],
      getFolderWorkspaces: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep only reads id and folderPath.
        [{ id: 'live-folder-1', folderPath: sharedFolder }] as ReturnType<
          NonNullable<ReturnType<typeof partialRuntimeStore>['getFolderWorkspaces']>
        >,
      getWorkspaceSession: (hostId) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep only reads sleepingAgentSessionsByPaneKey.
        (hostId === LOCAL_EXECUTION_HOST_ID
          ? {
              sleepingAgentSessionsByPaneKey: {
                livePane: {
                  paneKey: 'livePane',
                  worktreeId: liveFolderKey,
                  agent: 'pi',
                  providerSession: { key: 'session_id', id: fLiveClaimedPi.sessionId },
                  prompt: '',
                  state: 'waiting',
                  capturedAt: OLD_MS,
                  updatedAt: OLD_MS
                },
                liveCodexPane: {
                  paneKey: 'liveCodexPane',
                  worktreeId: liveFolderKey,
                  agent: 'codex',
                  providerSession: { key: 'thread_id', id: fLiveClaimedCodex.sessionId },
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
      getDeletedWorkspaceFolders: () => tombstones,
      recordDeletedWorkspaceFolder: (entry, now, options) => {
        tombstones = appendDeletedWorkspaceFolderTombstone(tombstones, entry, now, options)
      },
      getSettings: () => ({
        workspaceDir: join(home, 'workspaces'),
        nestWorkspaces: false,
        deleteOrcaChatsWithWorkspace: false,
        deleteAgentTranscriptsWithWorkspace: true
      })
    })

    recordDeletedWorkspaceTombstoneFromLifecycle(
      store,
      {
        kind: 'removed',
        worktreeId: deletedFolderKey,
        path: sharedFolder,
        hostId: 'local',
        capturedSessions: [
          { agent: 'claude', providerSessionId: fCapClaude.sessionId },
          { agent: 'codex', providerSessionId: fCapCodex.sessionId },
          { agent: 'pi', providerSessionId: fCapPi.sessionId },
          { agent: 'cursor', providerSessionId: fCapCursor.sessionId },
          { agent: 'pi', providerSessionId: fOutsidePi.sessionId },
          { agent: 'pi', providerSessionId: fAfterRemovedPi.sessionId },
          { agent: 'pi', providerSessionId: fLiveClaimedPi.sessionId },
          { agent: 'codex', providerSessionId: fLiveClaimedCodex.sessionId },
          { agent: 'claude', providerSessionId: fClaudeRecentSub.sessionId },
          { agent: 'pi', providerSessionId: fTraversalPi.sessionId },
          { agent: 'pi', providerSessionId: fOutwardLinkPi.sessionId }
        ]
      },
      REMOVED_AT
    )

    const writerLocks = createCodexWriterLockSession()
    const codexKept = createCodexRolloutDeleteKeptCounts()
    const references = createCodexRolloutHistoryReferences(join(home, 'codex-refs.json'))
    const toRow = (f: ReturnType<typeof makeFixture>, date = OLD_DATE) => ({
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
      listSessions: async () => [
        toRow(fCapClaude),
        // Archived-only Codex row has no sessionId; matched via codexRolloutThreadId(filePath).
        { ...toRow(fCapCodex), sessionId: undefined },
        toRow(fCapPi),
        toRow(fCapCursor),
        toRow(fSiblingPi),
        toRow(fSiblingCursor),
        toRow(fOutsidePi),
        toRow(fAfterRemovedPi, afterRemoved),
        toRow(fLiveClaimedPi),
        toRow(fLiveClaimedCodex),
        toRow(fClaudeRecentSub),
        toRow(fTraversalPi),
        toRow(fOutwardLinkPi)
      ],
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
        deleteAiVaultSessionsIfUnchanged(
          {
            ...req,
            rootOptions: {
              piSessionsDir: join(home, '.pi', 'agent', 'sessions'),
              cursorProjectsDir: join(home, '.cursor', 'projects')
            }
          },
          sig
        ),
      isEnabled: () => true,
      onSummary: () => {}
    })

    expect(existsSync(sharedFolder)).toBe(true)
    expect(existsSync(fCapClaude.filePath)).toBe(false)
    expect(existsSync(fCapCodex.filePath)).toBe(false)
    expect(existsSync(fCapPi.filePath)).toBe(false)
    expect(existsSync(fCapCursor.filePath)).toBe(false)
    expect(existsSync(fCapCursor.sidecarPath!)).toBe(false)
    expect(existsSync(fSiblingPi.filePath)).toBe(true)
    expect(existsSync(fSiblingCursor.filePath)).toBe(true)
    expect(existsSync(fSiblingCursor.sidecarPath!)).toBe(true)
    expect(existsSync(fOutsidePi.filePath)).toBe(true)
    expect(existsSync(fAfterRemovedPi.filePath)).toBe(true)
    expect(existsSync(fLiveClaimedPi.filePath)).toBe(true)
    expect(existsSync(fLiveClaimedCodex.filePath)).toBe(true)
    expect(existsSync(fClaudeRecentSub.filePath)).toBe(true)
    expect(existsSync(fTraversalPi.filePath)).toBe(true)
    expect(existsSync(fOutwardLinkPi.filePath)).toBe(true)
    expect(parts.transcripts.deleted).toBe(4)
    expect(parts.transcripts.failed).toBe(0)

    const capped = normalizeCapturedDeletedWorkspaceSessions(
      Array.from({ length: MAX_DELETED_WORKSPACE_CAPTURED_SESSIONS + 25 }, (_, i) => ({
        agent: 'pi',
        providerSessionId: `s-${i}`
      }))
    )
    expect(capped).toHaveLength(MAX_DELETED_WORKSPACE_CAPTURED_SESSIONS)

    // Dangling outward symlink and `..` before symlink are rejected by isCwdInsideExistingFolder.
    const danglingLink = join(sharedFolder, 'dangling-outside')
    symlinkSync(join(outsideDir, 'missing-target'), danglingLink)
    expect(await isCwdInsideExistingFolder(danglingLink, sharedFolder)).toBe(false)
    expect(await isCwdInsideExistingFolder(`${outwardLink}/../shared-folder`, sharedFolder)).toBe(
      false
    )

    // 65 distinct folder tombstones resume past the 64-path cap on the next sweep via resumeAfter.
    const manyFolders = Array.from({ length: 65 }, (_, i) => {
      const dir = join(home, `many-${String(i).padStart(2, '0')}`)
      mkdirSync(dir, { recursive: true })
      return {
        path: dir,
        worktreeId: folderWorkspaceKey(`many-${String(i).padStart(2, '0')}`),
        removedAt: REMOVED_AT,
        capturedSessions: [{ agent: 'pi', providerSessionId: `s-${i}` }]
      }
    })
    const manyStore = partialRuntimeStore({
      getRepos: () => [],
      getDeletedWorkspaceFolders: () => manyFolders,
      getSettings: () => ({
        workspaceDir: join(home, 'workspaces'),
        nestWorkspaces: false,
        deleteOrcaChatsWithWorkspace: false,
        deleteAgentTranscriptsWithWorkspace: true
      })
    })
    const seenPass1: string[] = []
    const pass1 = await sweepDeletedWorkspaceChatHistory({
      store: manyStore,
      now: NOW,
      listSessions: async (scopePaths) => {
        seenPass1.push(...scopePaths)
        return []
      },
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      isEnabled: () => true,
      onSummary: () => {}
    })
    expect(seenPass1).toHaveLength(64)
    expect(pass1.resumeAfter).toBeDefined()
    const seenPass2: string[] = []
    const pass2 = await sweepDeletedWorkspaceChatHistory({
      store: manyStore,
      now: NOW,
      resumeAfter: pass1.resumeAfter,
      listSessions: async (scopePaths) => {
        seenPass2.push(...scopePaths)
        return []
      },
      deleteSessions: async () => ({ deleted: 0, failed: 0, freedBytes: 0 }),
      isEnabled: () => true,
      onSummary: () => {}
    })
    expect(seenPass2).toEqual([manyFolders[64]!.path])
    expect(pass2.resumeAfter).toBeUndefined()
  })
})

it('keeps Windows paths that match only through a symlink without resolving them', async () => {
  const fs = await import('node:fs/promises')
  const realpathProbe = vi.spyOn(fs, 'realpath')
  const platform = process.platform
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const answers = [
      { letter: 'C', share: null, at: Date.parse('2026-06-01T12:00:00Z'), lookup: 'read' as const }
    ]
    expect(await isCwdInsideExistingFolder('C:\\alias\\chat', 'C:\\work', undefined, answers)).toBe(
      false
    )
    expect(
      await isCwdInsideExistingFolder('C:\\vanished\\chat', 'C:\\vanished', undefined, answers)
    ).toBe(false)
    expect(realpathProbe).not.toHaveBeenCalled()
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.useRealTimers()
    realpathProbe.mockRestore()
  }
})
