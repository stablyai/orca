import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { cloneWorkspaceSessionState } from '../../restoring-sessions/session-owner-fields'
import { rollbackWorkspaceSessionAfterFailedAsyncWrite } from '../../restoring-sessions/workspace-session-write-rollback'
import { closeLeafOrTab } from '../../terminal-topology/terminal-topology-commit'
import { Store } from '../store'
import { DelayedAuthority } from './profile-state-delayed-authority-fixture'

export const PARTITIONS: readonly ExecutionHostId[] = [
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId('host-a'),
  toSshExecutionHostId('host-b'),
  toSshExecutionHostId('host-c')
]

export const WORKSPACES_BY_HOST: ReadonlyMap<ExecutionHostId, readonly [string, string]> = new Map([
  [PARTITIONS[0]!, ['repo-local::/tmp/wt-local-1', 'repo-local::/tmp/wt-local-2']],
  [PARTITIONS[1]!, ['repo-a::/tmp/wt-a-1', 'repo-a::/tmp/wt-a-2']],
  [PARTITIONS[2]!, ['repo-b::/tmp/wt-b-1', 'repo-b::/tmp/wt-b-2']],
  [PARTITIONS[3]!, ['repo-c::/tmp/wt-c-1', 'repo-c::/tmp/wt-c-2']]
])

const cleanups: (() => Promise<void>)[] = []
let appDir = ''

export async function cleanupMultiPartitionStores(): Promise<void> {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  if (appDir) {
    rmSync(appDir, { recursive: true, force: true })
    appDir = ''
  }
}

export async function releaseOpenStores(): Promise<void> {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function deterministicUuid(n: number): string {
  return `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
}

export function normalizeDynamicFields(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, entry) => (key === 'createdAt' || key === 'closedAt' ? 0 : entry))
  )
}

export type TestHarness = {
  store: Store
  authority: DelayedAuthority
  readDiskState: () => PersistedState
}

export async function createMultiPartitionStore(): Promise<TestHarness> {
  if (!appDir) {
    appDir = mkdtempSync(join(tmpdir(), 'orca-group-commit-app-'))
    installFakeAppEnvironment({ getPath: () => appDir })
  }
  const directory = mkdtempSync(join(tmpdir(), 'orca-group-commit-store-'))
  const dbPath = join(directory, 'profile-state.db')
  const inner = new ProfileStateSqliteAuthority(dbPath, 'group-commit-test')
  const base = buildProfileStateCutoverFixture(directory)
  const repos = [
    { id: 'repo-local', path: '/tmp/repo-local', displayName: 'local', connectionId: null },
    { id: 'repo-a', path: '/tmp/repo-a', displayName: 'host-a', connectionId: 'host-a' },
    { id: 'repo-b', path: '/tmp/repo-b', displayName: 'host-b', connectionId: 'host-b' },
    { id: 'repo-c', path: '/tmp/repo-c', displayName: 'host-c', connectionId: 'host-c' }
  ]
  const workspaceSessionsByHostId: Record<
    string,
    ReturnType<typeof getDefaultWorkspaceSession>
  > = {}
  for (const hostId of PARTITIONS.slice(1)) {
    workspaceSessionsByHostId[hostId] = getDefaultWorkspaceSession()
  }
  inner.writeSerializedState(
    Buffer.from(
      JSON.stringify({
        ...base,
        repos,
        workspaceSession: getDefaultWorkspaceSession(),
        workspaceSessionsByHostId
      })
    )
  )
  const authority = new DelayedAuthority(inner)
  const store = new Store({
    dataFile: join(directory, 'orca-data.json'),
    profileStateAuthority: authority
  })
  cleanups.push(async () => {
    await store.freezeWritesAsync()
    rmSync(directory, { recursive: true, force: true })
  })
  await store.flushPendingOrThrowAsync()
  let seq = 1
  for (const hostId of PARTITIONS) {
    for (const workspace of WORKSPACES_BY_HOST.get(hostId)!) {
      for (let i = 0; i < 2; i++) {
        const tabId = `seed-tab-${seq}`
        const leafId = deterministicUuid(seq)
        seq++
        await store.applyLayoutCommand({ type: 'createTerminalTab', workspace, tabId, leafId }, [
          hostId
        ])
      }
    }
  }
  authority.captures.length = 0
  const readDiskState = (): PersistedState => {
    const reader = new ProfileStateSqliteAuthority(dbPath, 'group-commit-test')
    try {
      return JSON.parse(reader.readSerializedState() ?? '{}')
    } finally {
      reader.close()
    }
  }
  return { store, authority, readDiskState }
}

export function snapshotStore(harness: TestHarness) {
  const memorySessions = Object.fromEntries(
    PARTITIONS.map((hostId) => [
      hostId,
      normalizeDynamicFields(harness.store.getWorkspaceSession(hostId))
    ])
  )
  const heldLayouts = Object.fromEntries(
    PARTITIONS.map((hostId) => [
      hostId,
      normalizeDynamicFields(harness.store.getHeldLayouts(hostId) ?? {})
    ])
  )
  const disk = harness.readDiskState()
  const diskSessions = {
    local: normalizeDynamicFields(disk.workspaceSession),
    remote: normalizeDynamicFields(disk.workspaceSessionsByHostId)
  }
  return { memorySessions, heldLayouts, diskSessions }
}

export type Op =
  | { kind: 'layout'; hostId: ExecutionHostId; command: LayoutCommand }
  | {
      kind: 'crossPartitionMove'
      fromHostId: ExecutionHostId
      toHostId: ExecutionHostId
      command: Extract<LayoutCommand, { type: 'moveTabToWorkspace' }>
    }
  | {
      kind: 'bindPty'
      hostId: ExecutionHostId
      worktreeId: string
      tabId: string
      leafId: string
      ptyId: string
    }
  | {
      kind: 'retirePty'
      hostId: ExecutionHostId
      worktreeId: string
      tabId: string
      leafId: string
      ptyId: string
    }
  | { kind: 'runtimeClose'; hostId: ExecutionHostId; worktreeId: string; tabId: string }
  | {
      kind: 'cloneRollback'
      hostId: ExecutionHostId
      worktreeId: string
      paneKey: string
      marker: string
    }
  | {
      kind: 'unflaggedNoRollback'
      hostId: ExecutionHostId
      worktreeId: string
      paneKey: string
      marker: string
    }

export function executeOp(store: Store, op: Op): Promise<unknown> {
  switch (op.kind) {
    case 'layout':
      return store.applyLayoutCommand(op.command, [op.hostId])
    case 'crossPartitionMove':
      return store.moveTabToWorkspaceAcrossPartitions(op.command, op.fromHostId, op.toHostId)
    case 'bindPty':
      return store.persistPtyBinding(
        {
          worktreeId: op.worktreeId,
          tabId: op.tabId,
          leafId: op.leafId,
          ptyId: op.ptyId,
          mayCreate: false
        },
        op.hostId
      )
    case 'retirePty':
      return store.retirePtyBinding(
        { worktreeId: op.worktreeId, tabId: op.tabId, leafId: op.leafId, ptyId: op.ptyId },
        op.hostId
      )
    case 'runtimeClose':
      return store.runDurableMutation(
        closeLeafOrTab({
          worktreeId: op.worktreeId,
          target: { kind: 'tab', tabId: op.tabId },
          options: { force: true, allowMissing: true },
          requestedSession: null,
          ownerMatches: () => true,
          hostIds: () => [op.hostId],
          getSession: (hostId) => store.getWorkspaceSession(hostId),
          setSession: (session, hostId) => store.setWorkspaceSession(session, hostId),
          onClosed: () => {}
        }),
        { keepOnWriteFailure: true }
      )
    case 'cloneRollback':
      return store.runDurableMutation(() => {
        const original = cloneWorkspaceSessionState(store.getWorkspaceSession(op.hostId))
        const next = cloneWorkspaceSessionState(original)
        next.sleepingAgentSessionsByPaneKey = {
          ...next.sleepingAgentSessionsByPaneKey,
          [op.paneKey]: {
            paneKey: op.paneKey,
            worktreeId: op.worktreeId,
            agent: 'claude',
            providerSession: { key: 'session_id', id: op.marker },
            prompt: '',
            state: 'done',
            capturedAt: 1,
            updatedAt: 1
          }
        }
        store.setWorkspaceSession(next, op.hostId)
        const staged = cloneWorkspaceSessionState(store.getWorkspaceSession(op.hostId))
        return {
          value: true,
          rollback: () => {
            const current = store.getWorkspaceSession(op.hostId)
            const rolledBack = rollbackWorkspaceSessionAfterFailedAsyncWrite(
              original,
              staged,
              current
            )
            if (rolledBack !== current) {
              store.setWorkspaceSession(rolledBack, op.hostId)
            }
          }
        }
      })
    case 'unflaggedNoRollback':
      return store.runDurableMutation(() => {
        const current = store.getWorkspaceSession(op.hostId)
        store.setWorkspaceSession(
          {
            ...current,
            sleepingAgentSessionsByPaneKey: {
              ...current.sleepingAgentSessionsByPaneKey,
              [op.paneKey]: {
                paneKey: op.paneKey,
                worktreeId: op.worktreeId,
                agent: 'claude',
                providerSession: { key: 'session_id', id: op.marker },
                prompt: '',
                state: 'done',
                capturedAt: 1,
                updatedAt: 1
              }
            }
          },
          op.hostId
        )
        return { value: true }
      })
  }
}
