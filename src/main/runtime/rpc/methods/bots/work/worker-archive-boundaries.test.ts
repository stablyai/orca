import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../../../orchestration/db/reader-worker/orchestration-reader-entry'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { ORCHESTRATION_FEDERATION_CONTROL_METHODS } from '../../../../orchestration/legacy-remote/federation-control'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createWorkerReleaseFixture } from '../../orchestration/worker/release/worker-release.test-fixture'

const tempDirs: string[] = []
const dbs: OrchestrationDb[] = []

function openFileDb(): { db: OrchestrationDb; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-archive-boundaries-'))
  tempDirs.push(dir)
  const path = join(dir, 'orchestration.db')
  const db = new OrchestrationDb(path)
  dbs.push(db)
  return { db, path }
}

afterEach(() => {
  closeOrchestrationReader()
  setStructuredAgentSessionHost(null)
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('worker archive reader isolation (#88729)', () => {
  it('serves v3 remote attachment structured_journal archive via reader snapshot with zero main-thread SQLite SELECTs', async () => {
    const f = createWorkerReleaseFixture()
    const { db, path } = openFileDb()
    f.db.close()
    f.db = db
    vi.spyOn(f.runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)

    const handle = 'structworker_v3_attach'
    const sessionId = 'sess-att-v3'
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
          home_run_id, dispatch_id, task_id, home_peer_fingerprint, protocol_version,
          runtime_epoch, capability_hash, pane_key, process_incarnation,
          state, stage, worktree_id, terminal_handle, setup_state, effects, residual_resources, depth
        ) VALUES (
          'home-v3', 'disp-v3', 'task-v3', 'fp-v3-owner', 1,
          'epoch-v3', 'cap-v3', 'pane-v3', ?,
          'succeeded', 'released', 'repo::/wt/v3', ?, 'not_applicable', '[]', '[]', 1
        )`
      )
      .run(`structured:${sessionId}`, handle)
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
          id, origin_dispatch_id, owner_dispatch_id, worktree_id,
          terminal_handle, pane_key, process_incarnation, host_scope, ownership_state, release_state
        ) VALUES (
          'res-v3', 'disp-v3', 'disp-v3', 'repo::/wt/v3',
          ?, 'pane-v3', ?, '{"kind":"local","hostId":"local"}', 'released', 'released'
        )`
      )
      .run(handle, `structured:${sessionId}`)
    db.terminalArchives.storeWorkerTerminalArchive({
      dispatchId: 'disp-v3',
      resourceId: 'res-v3',
      kind: 'structured_journal',
      content: JSON.stringify({
        version: 3,
        agent: 'claude',
        sessionId
      })
    })

    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal structured host covers deletedChats, record lookup, and history read.
      {
        history: async () => ({
          ok: true,
          page: {
            items: [
              {
                itemId: 'item-1',
                revision: 1,
                sequence: 1,
                observedAt: 1,
                body: {
                  kind: 'message',
                  role: 'assistant',
                  blocks: [{ type: 'text', text: 'v3 journal off main' }]
                }
              }
            ],
            hasOlder: false,
            oldestCursor: null
          }
        }),
        deps: {
          store: {
            deletedChats: { hasSession: () => false },
            getConversation: (id: string) =>
              id === sessionId
                ? {
                    sessionId,
                    provider: 'claude',
                    location: { executionHostId: 'local', workspaceId: 'repo::/wt/v3' },
                    clearedTo: undefined
                  }
                : null,
            listConversations: () => [
              {
                sessionId,
                provider: 'claude',
                location: { executionHostId: 'local', workspaceId: 'repo::/wt/v3' },
                clearedTo: undefined
              }
            ],
            getVisibleSessionTabIndex: () => new Map()
          }
        }
      } as never
    )

    vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_db, read, args) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: passes the real reader request envelope straight to handleOrchestrationRead.
      const response = handleOrchestrationRead({ id: 1, path, read, args } as never)
      if (!response.ok) {
        throw new Error(response.error)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handleOrchestrationRead returns the value matching the requested read.
      return response.value as never
    })

    const mainPrepare = vi.spyOn(db.db, 'prepare')
    mainPrepare.mockClear()

    const readArchive = ORCHESTRATION_FEDERATION_CONTROL_METHODS.find(
      (method) => method.name === 'orchestration.federationReadArchive'
    )!
    const reply = await readArchive.handler(
      { dispatchId: 'disp-v3' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads runtime and authenticatedCallerFingerprint.
      { runtime: f.runtime, authenticatedCallerFingerprint: 'fp-v3-owner' } as never
    )

    expect(reply).toMatchObject({
      dispatchId: 'disp-v3',
      output: { archived: true, source: 'transcript' }
    })
    expect(JSON.stringify(reply)).toContain('v3 journal off main')
    const mainSelects = mainPrepare.mock.calls.filter(([sql]) =>
      /^\s*(SELECT|WITH)\b/i.test(String(sql))
    )
    expect(mainSelects).toEqual([])
  })
})
