import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { TopoRuntimeService } from '../../runtime/topo-runtime'
import { createWorkspaceCleanupRunnerGate } from './workspace-cleanup-runner-gate'
import { getWorkspaceCleanupRunner } from './workspace-cleanup-runner-registry'
import { startWorkspaceCleanupRunner } from './workspace-cleanup-runner-startup'

let root = ''
afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

it('queues the settings run a launch-time runner would after cleanup is turned on later', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  root = mkdtempSync(join(tmpdir(), 'topo-cleanup-gate-'))
  const listeners = new Set<(event: RuntimeClientEvent) => void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate and runner only subscribe to client events.
  const runtime = {
    onClientEvent: (listener: (event: RuntimeClientEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notifyWorkspaceCleanupRunFinished: () => {}
  } as unknown as TopoRuntimeService
  let settings = { deleteTopoChatsWithWorkspace: false }
  const store = partialRuntimeStore({
    getRepos: () => [],
    getSettings: () => settings,
    getProfileStorageDirectory: () => root
  })
  const gate = createWorkspaceCleanupRunnerGate({
    runtime,
    store,
    isQuitting: () => false,
    load: async (afterRuleLessStartup) =>
      startWorkspaceCleanupRunner(runtime, store, afterRuleLessStartup)
  })

  await gate.startAtLaunch()
  expect(getWorkspaceCleanupRunner(runtime)).toBeUndefined()

  settings = { deleteTopoChatsWithWorkspace: true }
  const turnedOnAt = Date.now()
  const turnedOn: RuntimeClientEvent = {
    type: 'settingsChanged',
    keys: ['deleteTopoChatsWithWorkspace']
  }
  for (const listener of listeners) {
    listener(turnedOn)
  }
  const runner = await gate.ensure()
  try {
    expect((await runner!.report()).nextRunAt).toBe(turnedOnAt + 10_000)
  } finally {
    runner?.stop()
  }
})
