// Shared multi-partition Store + WorkspaceLayoutStream harness for adversarial group-commit tests.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { WorkspaceLayoutStream } from '../../../runtime/terminal/surface/workspace-layout-stream'
import { Store } from '../store'
import { DelayedAuthority } from './profile-state-delayed-authority-fixture'

export const LOCAL_HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
export const REMOTE_HOST: ExecutionHostId = toSshExecutionHostId('host-a')
export const LOCAL_WS = 'repo-local::/tmp/wt-local-1'
export const REMOTE_WS = 'repo-a::/tmp/wt-a-1'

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

export function deterministicUuid(n: number): string {
  return `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
}

export function normalizeDynamicFields(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, entry) => (key === 'createdAt' || key === 'closedAt' ? 0 : entry))
  )
}

export type FrameTracker = {
  stream: WorkspaceLayoutStream
  layouts: Map<string, PublishedWorkspaceLayout>
  events: WorkspaceLayoutStreamEvent[]
  lastSeq: () => number
  layoutAtSeq: (seq: number, workspace: string) => PublishedWorkspaceLayout | undefined
  stop: () => void
}

function attachLayoutStream(store: Store): FrameTracker {
  const stream = new WorkspaceLayoutStream({
    store: () => store,
    homeHostId: (key) => (key.startsWith('repo-a::') ? REMOTE_HOST : LOCAL_HOST),
    liveTitle: () => null
  })
  const layouts = new Map<string, PublishedWorkspaceLayout>()
  const events: WorkspaceLayoutStreamEvent[] = []
  const history = new Map<number, Map<string, PublishedWorkspaceLayout>>()
  const sub = stream.subscribe((event) => {
    events.push(event)
    if (event.type === 'records') {
      for (const change of event.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(layouts.get(change.key), change)
        if (next) {
          layouts.set(change.key, next)
        } else {
          layouts.delete(change.key)
        }
      }
      history.set(event.seq, new Map(layouts))
    } else if (event.type === 'workspace') {
      layouts.set(event.key, event.layout)
      if (event.seq !== undefined) {
        history.set(event.seq, new Map(layouts))
      }
    } else if (event.type === 'removed') {
      layouts.delete(event.key)
      if (event.seq !== undefined) {
        history.set(event.seq, new Map(layouts))
      }
    }
  })
  for (const entry of sub.snapshot) {
    layouts.set(entry.key, entry.layout)
  }
  history.set(sub.seq, new Map(layouts))
  return {
    stream,
    layouts,
    events,
    lastSeq: () => events.at(-1)?.seq ?? sub.seq,
    layoutAtSeq: (seq, workspace) => history.get(seq)?.get(workspace),
    stop: sub.unsubscribe
  }
}

export type AdversarialHarness = {
  store: Store
  authority: DelayedAuthority
  frames: FrameTracker
  pauseWrite: () => ReturnType<DelayedAuthority['pause']>
  readDiskState: () => PersistedState
  seedTabs: {
    localTab1: { tabId: string; leafId: string }
    localTab2: { tabId: string; leafId: string }
    remoteTab1: { tabId: string; leafId: string }
  }
}

export async function createAdversarialHarness(): Promise<AdversarialHarness> {
  if (!appDir) {
    appDir = mkdtempSync(join(tmpdir(), 'orca-group-commit-adv-app-'))
    installFakeAppEnvironment({ getPath: () => appDir })
  }
  const directory = mkdtempSync(join(tmpdir(), 'orca-group-commit-adv-store-'))
  const dbPath = join(directory, 'profile-state.db')
  const inner = new ProfileStateSqliteAuthority(dbPath, 'group-commit-adv')
  const base = buildProfileStateCutoverFixture(directory)
  inner.writeSerializedState(
    Buffer.from(
      JSON.stringify({
        ...base,
        repos: [
          { id: 'repo-local', path: '/tmp/repo-local', displayName: 'local', connectionId: null },
          { id: 'repo-a', path: '/tmp/repo-a', displayName: 'host-a', connectionId: 'host-a' }
        ],
        workspaceSession: getDefaultWorkspaceSession(),
        workspaceSessionsByHostId: {
          [REMOTE_HOST]: getDefaultWorkspaceSession()
        }
      })
    )
  )
  const authority = new DelayedAuthority(inner)
  const openGates: ReturnType<DelayedAuthority['pause']>[] = []
  const pauseWrite = () => {
    const gate = authority.pause()
    openGates.push(gate)
    return gate
  }
  const store = new Store({
    dataFile: join(directory, 'orca-data.json'),
    profileStateAuthority: authority
  })
  const frames = attachLayoutStream(store)
  cleanups.push(async () => {
    // Release any paused write gates so store.freezeWritesAsync() cannot hang after an assertion fails.
    for (const gate of openGates.splice(0)) {
      gate.finish.resolve()
    }
    frames.stop()
    await store.freezeWritesAsync().catch(() => {})
    rmSync(directory, { recursive: true, force: true })
  })
  await store.flushPendingOrThrowAsync()

  const localTab1 = { tabId: 'seed-tab-1', leafId: deterministicUuid(1) }
  const localTab2 = { tabId: 'seed-tab-2', leafId: deterministicUuid(2) }
  const remoteTab1 = { tabId: 'remote-tab-1', leafId: deterministicUuid(3) }

  await store.applyLayoutCommand({ type: 'createTerminalTab', workspace: LOCAL_WS, ...localTab1 }, [
    LOCAL_HOST
  ])
  await store.applyLayoutCommand({ type: 'createTerminalTab', workspace: LOCAL_WS, ...localTab2 }, [
    LOCAL_HOST
  ])
  await store.applyLayoutCommand(
    { type: 'createTerminalTab', workspace: REMOTE_WS, ...remoteTab1 },
    [REMOTE_HOST]
  )
  authority.captures.length = 0
  frames.events.length = 0

  const readDiskState = (): PersistedState => {
    const reader = new ProfileStateSqliteAuthority(dbPath, 'group-commit-adv')
    try {
      return JSON.parse(reader.readSerializedState() ?? '{}')
    } finally {
      reader.close()
    }
  }
  return {
    store,
    authority,
    frames,
    pauseWrite,
    readDiskState,
    seedTabs: { localTab1, localTab2, remoteTab1 }
  }
}

export function snapshotAll(harness: AdversarialHarness) {
  const disk = harness.readDiskState()
  return {
    memoryLocal: normalizeDynamicFields(harness.store.getWorkspaceSession(LOCAL_HOST)),
    memoryRemote: normalizeDynamicFields(harness.store.getWorkspaceSession(REMOTE_HOST)),
    heldLocal: normalizeDynamicFields(harness.store.getHeldLayouts(LOCAL_HOST) ?? {}),
    heldRemote: normalizeDynamicFields(harness.store.getHeldLayouts(REMOTE_HOST) ?? {}),
    frameLocal: normalizeDynamicFields(harness.frames.layouts.get(LOCAL_WS) ?? null),
    frameRemote: normalizeDynamicFields(harness.frames.layouts.get(REMOTE_WS) ?? null),
    diskLocal: normalizeDynamicFields(disk.workspaceSession),
    diskRemote: normalizeDynamicFields(disk.workspaceSessionsByHostId?.[REMOTE_HOST])
  }
}
