// Differential and invariant tests for bounded group commit on PrimaryStateWriteOperations.runDurableMutation:
// 1) 30-seed randomized differential test against sequential one-at-a-time execution across 4 partitions,
//    mixed layout + binding commands, refusals, view-only edits, closes, cross-partition moves, and injected failures.
// 2) Atomicity (layout + terminal bindings in one worker transaction), reply-means-saved, reverse-order rollback +
//    republication, stay-closed-and-retry isolation for closes, and bounded batch flushing.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { Store } from '../store'
import { MAX_DURABLE_MUTATION_BATCH_SIZE } from './primary-state-writes'
import { DelayedAuthority } from './profile-state-delayed-authority-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const PARTITIONS: readonly ExecutionHostId[] = [
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId('host-a'),
  toSshExecutionHostId('host-b'),
  toSshExecutionHostId('host-c')
]

const WORKSPACES_BY_HOST: ReadonlyMap<ExecutionHostId, readonly [string, string]> = new Map([
  [PARTITIONS[0]!, ['repo-local::/tmp/wt-local-1', 'repo-local::/tmp/wt-local-2']],
  [PARTITIONS[1]!, ['repo-a::/tmp/wt-a-1', 'repo-a::/tmp/wt-a-2']],
  [PARTITIONS[2]!, ['repo-b::/tmp/wt-b-1', 'repo-b::/tmp/wt-b-2']],
  [PARTITIONS[3]!, ['repo-c::/tmp/wt-c-1', 'repo-c::/tmp/wt-c-2']]
])

const cleanups: (() => Promise<void>)[] = []
let appDir = ''

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  if (appDir) {
    rmSync(appDir, { recursive: true, force: true })
    appDir = ''
  }
})

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function deterministicUuid(n: number): string {
  return `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
}

function normalizeDynamicFields(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, entry) => (key === 'createdAt' || key === 'closedAt' ? 0 : entry))
  )
}

type TestHarness = {
  store: Store
  authority: DelayedAuthority
  readDiskState: () => PersistedState
}

async function createMultiPartitionStore(): Promise<TestHarness> {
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
  // Seed two initial terminal tabs per workspace so commands have live targets from round 1.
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

function snapshotStore(harness: TestHarness) {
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

type Op =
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

function executeOp(store: Store, op: Op): Promise<unknown> {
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
        {
          worktreeId: op.worktreeId,
          tabId: op.tabId,
          leafId: op.leafId,
          ptyId: op.ptyId
        },
        op.hostId
      )
  }
}

function generateRoundOps(
  rng: () => number,
  nextId: () => number,
  knownTabs: {
    hostId: ExecutionHostId
    workspace: string
    tabId: string
    leafId?: string
    ptyId?: string
  }[],
  count: number
): Op[] {
  const ops: Op[] = []
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!
  for (let i = 0; i < count; i++) {
    const roll = rng()
    const hostId = pick(PARTITIONS)
    const workspace = pick(WORKSPACES_BY_HOST.get(hostId)!)
    const id = nextId()
    if (roll < 0.16) {
      const tabId = `tab-${id}`
      const leafId = deterministicUuid(id)
      knownTabs.push({ hostId, workspace, tabId, leafId })
      ops.push({
        kind: 'layout',
        hostId,
        command: { type: 'createTerminalTab', workspace, tabId, leafId }
      })
      if (rng() < 0.5) {
        const ptyId = `pty-${id}`
        knownTabs.at(-1)!.ptyId = ptyId
        ops.push({ kind: 'bindPty', hostId, worktreeId: workspace, tabId, leafId, ptyId })
      }
    } else if (roll < 0.28) {
      const target = knownTabs.length > 0 ? pick(knownTabs) : undefined
      const tabId = target && rng() < 0.8 ? target.tabId : `missing-tab-${id}`
      const targetHost = target && rng() < 0.8 ? target.hostId : hostId
      const targetWs = target && rng() < 0.8 ? target.workspace : workspace
      ops.push({
        kind: 'layout',
        hostId: targetHost,
        command: {
          type: 'renameTab',
          workspace: targetWs,
          tabId,
          kind: 'custom',
          title: `title-${id}`
        }
      })
    } else if (roll < 0.38 && knownTabs.some((t) => t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.leafId))
      const newLeafId = deterministicUuid(id)
      knownTabs.push({
        hostId: target.hostId,
        workspace: target.workspace,
        tabId: target.tabId,
        leafId: newLeafId
      })
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'splitPane',
          workspace: target.workspace,
          tabId: target.tabId,
          leafId: target.leafId!,
          direction: rng() < 0.5 ? 'vertical' : 'horizontal',
          newLeafId
        }
      })
    } else if (roll < 0.48 && knownTabs.some((t) => t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.leafId))
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'renamePane',
          workspace: target.workspace,
          tabId: target.tabId,
          leafId: target.leafId!,
          title: `pane-${id}`
        }
      })
    } else if (roll < 0.57 && knownTabs.length > 0) {
      const target = pick(knownTabs)
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'setTabProps',
          workspace: target.workspace,
          tabId: target.tabId,
          isPinned: rng() < 0.4
        }
      })
    } else if (roll < 0.65) {
      const tabId = `ed-${id}`
      const fileId = `/tmp/file-${id}.ts`
      knownTabs.push({ hostId, workspace, tabId })
      ops.push({
        kind: 'layout',
        hostId,
        command: {
          type: 'openEditorTab',
          workspace,
          tabId,
          fileId,
          contentType: 'editor',
          file: { filePath: fileId, relativePath: `file-${id}.ts`, language: 'typescript' }
        }
      })
    } else if (roll < 0.72) {
      const tabId = `chat-${id}`
      knownTabs.push({ hostId, workspace, tabId })
      ops.push({
        kind: 'layout',
        hostId,
        command: {
          type: 'openAgentSessionTab',
          workspace,
          tabId,
          sessionId: `session-${id}`,
          agent: 'claude'
        }
      })
    } else if (roll < 0.78) {
      ops.push({
        kind: 'layout',
        hostId,
        command: {
          type: 'createEmptyGroup',
          workspace,
          groupId: `empty-group-${id}`,
          split: { besideGroupId: `group-beside-${id}`, direction: 'right' }
        }
      })
    } else if (roll < 0.86 && knownTabs.length > 0) {
      const target = pick(knownTabs)
      if (target.leafId && rng() < 0.5) {
        ops.push({
          kind: 'layout',
          hostId: target.hostId,
          command: {
            type: 'closePane',
            workspace: target.workspace,
            tabId: target.tabId,
            leafId: target.leafId
          }
        })
      } else {
        ops.push({
          kind: 'layout',
          hostId: target.hostId,
          command: {
            type: 'closeTabs',
            workspace: target.workspace,
            tabIds: [target.tabId],
            force: rng() < 0.7
          }
        })
      }
    } else if (roll < 0.93 && knownTabs.length > 0) {
      const target = pick(knownTabs)
      const destHost = pick(PARTITIONS.filter((candidate) => candidate !== target.hostId))
      const destWs = pick(WORKSPACES_BY_HOST.get(destHost)!)
      const newTabId = `moved-tab-${id}`
      const newEntityId = `moved-entity-${id}`
      knownTabs.push({ hostId: destHost, workspace: destWs, tabId: newTabId })
      ops.push({
        kind: 'crossPartitionMove',
        fromHostId: target.hostId,
        toHostId: destHost,
        command: {
          type: 'moveTabToWorkspace',
          workspace: target.workspace,
          toWorkspace: destWs,
          tabs: [{ tabId: target.tabId, newTabId, newEntityId }],
          groupId: `dest-group-${id}`
        }
      })
    } else if (knownTabs.some((t) => t.ptyId && t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.ptyId && t.leafId))
      ops.push({
        kind: 'retirePty',
        hostId: target.hostId,
        worktreeId: target.workspace,
        tabId: target.tabId,
        leafId: target.leafId!,
        ptyId: target.ptyId!
      })
    } else if (knownTabs.some((t) => t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.leafId))
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'sleep',
          workspace: target.workspace,
          paneKeys: [`${target.tabId}:${target.leafId!}`],
          records: [],
          recordOnly: true
        }
      })
    }
  }
  return ops
}

describe('durable mutation group commit', () => {
  it('matches sequential execution end state across 30 randomized seeds, 4 partitions, and injected failures', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (let seed = 1; seed <= 30; seed++) {
        const rng = mulberry32(seed * 7919)
        let seqId = 100
        const nextId = () => seqId++
        const seq = await createMultiPartitionStore()
        const batched = await createMultiPartitionStore()

        const knownTabs: {
          hostId: ExecutionHostId
          workspace: string
          tabId: string
          leafId?: string
          ptyId?: string
        }[] = []
        let seedIdx = 1
        for (const hostId of PARTITIONS) {
          for (const workspace of WORKSPACES_BY_HOST.get(hostId)!) {
            for (let i = 0; i < 2; i++) {
              knownTabs.push({
                hostId,
                workspace,
                tabId: `seed-tab-${seedIdx}`,
                leafId: deterministicUuid(seedIdx)
              })
              seedIdx++
            }
          }
        }

        for (let round = 0; round < 5; round++) {
          const opCount = 8 + Math.floor(rng() * 10)
          const ops = generateRoundOps(rng, nextId, knownTabs, opCount)
          const injectFailure = round === 2 || (round === 4 && seed % 2 === 0)

          if (injectFailure) {
            seq.authority.setFailAllWrites(true)
            batched.authority.setFailAllWrites(true)
            for (const op of ops) {
              await executeOp(seq.store, op).catch(() => {})
            }
            await Promise.allSettled(ops.map((op) => executeOp(batched.store, op)))
            seq.authority.setFailAllWrites(false)
            batched.authority.setFailAllWrites(false)
            // Drain stayed-closed retry saves scheduled by keptOnWriteFailure.
            await seq.store.flushPendingOrThrowAsync()
            await batched.store.flushPendingOrThrowAsync()
          } else {
            const seqResults: unknown[] = []
            for (const op of ops) {
              seqResults.push(await executeOp(seq.store, op))
            }
            const gate = batched.authority.pause()
            const firstPromise = executeOp(batched.store, ops[0]!)
            const restPromises = ops.slice(1).map((op) => executeOp(batched.store, op))
            gate.finish.resolve()
            const batchResults = await Promise.all([firstPromise, ...restPromises])
            expect(normalizeDynamicFields(batchResults)).toEqual(normalizeDynamicFields(seqResults))
          }

          expect(snapshotStore(batched), `seed=${seed} round=${round}`).toEqual(snapshotStore(seq))
        }

        // Release per-seed stores promptly to keep file descriptors bounded.
        for (const cleanup of cleanups.splice(0)) {
          await cleanup()
        }
      }
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  }, 60_000)

  it('commits layout and terminal bindings atomically in one worker write and never replies before disk ack', async () => {
    const harness = await createMultiPartitionStore()
    const hostId = PARTITIONS[0]!
    const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
    const tabId = 'atomic-tab'
    const leafId = deterministicUuid(9001)
    const ptyId = 'pty-atomic-9001'

    const gate = harness.authority.pause()
    let settled = 0
    const p1 = harness.store
      .applyLayoutCommand({ type: 'createTerminalTab', workspace, tabId, leafId }, [hostId])
      .then((res) => {
        settled++
        return res
      })
    const p2 = harness.store
      .persistPtyBinding({ worktreeId: workspace, tabId, leafId, ptyId, mayCreate: false }, hostId)
      .then((res) => {
        settled++
        return res
      })
    const p3 = harness.store
      .applyLayoutCommand(
        { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'bound-and-named' },
        [hostId]
      )
      .then((res) => {
        settled++
        return res
      })

    await gate.started.promise
    // Reply-means-saved contract: none of the commands may resolve before the worker acks.
    await Promise.resolve()
    expect(settled).toBe(0)

    gate.finish.resolve()
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(r1).toMatchObject({ ok: true })
    expect(r2).toBe(true)
    expect(r3).toMatchObject({ ok: true })

    const disk = harness.readDiskState()
    const diskSession = disk.workspaceSession
    const savedTab = diskSession.tabsByWorktree[workspace]?.find((t) => t.id === tabId)
    expect(savedTab?.customTitle).toBe('bound-and-named')
    expect(diskSession.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]).toBe(ptyId)
  })

  it('orders cross-partition tab moves before subsequent edits and saves both partitions atomically', async () => {
    const harness = await createMultiPartitionStore()
    const fromHost = PARTITIONS[0]!
    const toHost = PARTITIONS[1]!
    const fromWs = WORKSPACES_BY_HOST.get(fromHost)![0]!
    const toWs = WORKSPACES_BY_HOST.get(toHost)![0]!
    const destGroupId = harness.store.getWorkspaceSession(toHost).tabGroups?.[toWs]?.[0]?.id
    expect(destGroupId).toBeTruthy()

    // moveTabToWorkspace moves editor tabs across partitions.
    const opened = await harness.store.applyLayoutCommand(
      {
        type: 'openEditorTab',
        workspace: fromWs,
        tabId: 'move-source-ed',
        fileId: '/tmp/move-source.ts',
        contentType: 'editor',
        file: {
          filePath: '/tmp/move-source.ts',
          relativePath: 'move-source.ts',
          language: 'typescript'
        }
      },
      [fromHost]
    )
    expect(opened).toMatchObject({ ok: true })

    const gate = harness.authority.pause()
    let settled = 0
    const pMove = harness.store
      .moveTabToWorkspaceAcrossPartitions(
        {
          type: 'moveTabToWorkspace',
          workspace: fromWs,
          toWorkspace: toWs,
          tabs: [
            {
              tabId: 'move-source-ed',
              newTabId: 'moved-tab-1',
              newEntityId: '/tmp/move-source.ts'
            }
          ],
          groupId: destGroupId!
        },
        fromHost,
        toHost
      )
      .then((res) => {
        settled++
        return res
      })
    const pPinAfter = harness.store
      .applyLayoutCommand(
        {
          type: 'setTabProps',
          workspace: toWs,
          tabId: 'moved-tab-1',
          isPinned: true
        },
        [toHost]
      )
      .then((res) => {
        settled++
        return res
      })

    await gate.started.promise
    await Promise.resolve()
    expect(settled).toBe(0)

    gate.finish.resolve()
    const [moveRes, pinRes] = await Promise.all([pMove, pPinAfter])
    expect(moveRes).toMatchObject({ ok: true })
    expect(pinRes).toMatchObject({ ok: true })

    const disk = harness.readDiskState()
    const localUnified = disk.workspaceSession.unifiedTabs?.[fromWs]
    const remoteUnified = disk.workspaceSessionsByHostId?.[toHost]?.unifiedTabs?.[toWs]
    expect(localUnified?.some((t) => t.id === 'move-source-ed')).toBe(false)
    expect(remoteUnified?.find((t) => t.id === 'moved-tab-1')?.isPinned).toBe(true)
  })

  it('rolls back a failed batch in reverse order, republishes, rejects all commands, and recovers on the next write', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const harness = await createMultiPartitionStore()
    const hostId = PARTITIONS[0]!
    const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
    const existingGroupId =
      harness.store.getWorkspaceSession(hostId).tabGroups?.[workspace]?.[0]?.id
    const before = snapshotStore(harness)
    const tabId = 'rollback-tab'
    const leafId = deterministicUuid(9100)

    const publishedHosts: (readonly string[] | null)[] = []
    const unsub = harness.store.onWorkspaceSessionOperationEnded((hosts) =>
      publishedHosts.push(hosts)
    )
    try {
      harness.authority.failNextWrite()
      const results = await Promise.allSettled([
        harness.store.applyLayoutCommand({ type: 'createTerminalTab', workspace, tabId, leafId }, [
          hostId
        ]),
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'v1' },
          [hostId]
        ),
        ...(existingGroupId
          ? [
              harness.store.applyLayoutCommand(
                {
                  type: 'createEmptyGroup',
                  workspace,
                  groupId: 'rollback-empty-group',
                  split: { besideGroupId: existingGroupId, direction: 'right' }
                },
                [hostId]
              )
            ]
          : []),
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'v2' },
          [hostId]
        ),
        harness.store.applyLayoutCommand(
          { type: 'setTabProps', workspace, tabId, isPinned: true },
          [hostId]
        )
      ])

      expect(results.every((entry) => entry.status === 'rejected')).toBe(true)
      // Rollback republishes with null (whole-scope notification) after reverse unwind.
      expect(publishedHosts.at(-1)).toBeNull()
      expect(snapshotStore(harness)).toEqual(before)

      // Next command commits cleanly after the rolled-back batch.
      const followUp = await harness.store.applyLayoutCommand(
        { type: 'createTerminalTab', workspace, tabId: 'after-rollback', leafId },
        [hostId]
      )
      expect(followUp).toMatchObject({ ok: true })
    } finally {
      unsub()
      errSpy.mockRestore()
    }
  })

  it('keeps closes closed and retries while rolling back surrounding rollbackable commands cleanly', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const keptTab = 'seed-tab-1'
      const closedTab = 'seed-tab-2'

      harness.authority.setFailAllWrites(true)
      const [beforeRename, closeOutcome, afterRename] = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId: keptTab, kind: 'custom', title: 'before-close' },
          [hostId]
        ),
        harness.store.applyLayoutCommand(
          { type: 'closeTabs', workspace, tabIds: [closedTab], force: true },
          [hostId]
        ),
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId: keptTab, kind: 'custom', title: 'after-close' },
          [hostId]
        )
      ])

      expect(beforeRename.status).toBe('rejected')
      expect(closeOutcome.status).toBe('fulfilled')
      expect(afterRename.status).toBe('rejected')

      harness.authority.setFailAllWrites(false)
      await harness.store.flushPendingOrThrowAsync()

      const tabs = harness.store.getWorkspaceSession(hostId).tabsByWorktree[workspace] ?? []
      expect(tabs.map((t) => t.id)).toEqual([keptTab])
      expect(tabs[0]?.customTitle).toBeNull()
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('bounds each group-commit batch so batch 1 replies without waiting on batch 2, and isolates a mid-burst failure', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const tabId = 'seed-tab-1'

      // Block an initial write so all subsequent commands queue while the disk is busy.
      const gate0 = harness.authority.pause()
      const trigger = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'trigger' },
        [hostId]
      )
      await gate0.started.promise

      const totalQueued = MAX_DURABLE_MUTATION_BATCH_SIZE + 40
      let batch1Settled = 0
      let batch2Settled = 0
      const queued: Promise<unknown>[] = []
      for (let i = 0; i < totalQueued; i++) {
        const p = harness.store
          .applyLayoutCommand(
            { type: 'renameTab', workspace, tabId, kind: 'custom', title: `burst-${i}` },
            [hostId]
          )
          .then((res) => {
            if (i < MAX_DURABLE_MUTATION_BATCH_SIZE) {
              batch1Settled++
            } else {
              batch2Settled++
            }
            return res
          })
        queued.push(p)
      }

      // Release trigger write; pause batch 1 write, then pause and fail batch 2 write.
      const gate1 = harness.authority.pause()
      gate0.finish.resolve()
      await trigger
      await gate1.started.promise

      const gate2 = harness.authority.pause()
      gate1.finish.resolve()
      await gate2.started.promise

      // Batch 1 must already have settled all MAX_DURABLE_MUTATION_BATCH_SIZE replies while batch 2 is still paused.
      await Promise.all(queued.slice(0, MAX_DURABLE_MUTATION_BATCH_SIZE))
      expect(batch1Settled).toBe(MAX_DURABLE_MUTATION_BATCH_SIZE)
      expect(batch2Settled).toBe(0)

      // Batch 2 fails and rolls back cleanly to batch 1's final committed title.
      harness.authority.failNextWrite()
      gate2.finish.resolve()
      const batch2Results = await Promise.allSettled(queued.slice(MAX_DURABLE_MUTATION_BATCH_SIZE))
      expect(batch2Results.every((entry) => entry.status === 'rejected')).toBe(true)
      const saved = harness.store
        .getWorkspaceSession(hostId)
        .tabsByWorktree[workspace]?.find((t) => t.id === tabId)
      expect(saved?.customTitle).toBe(`burst-${MAX_DURABLE_MUTATION_BATCH_SIZE - 1}`)
    } finally {
      errSpy.mockRestore()
    }
  })
})
