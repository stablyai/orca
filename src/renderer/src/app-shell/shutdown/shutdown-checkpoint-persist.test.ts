import { describe, expect, it, vi } from 'vitest'
import {
  createShutdownCheckpointPersist,
  type ShutdownCheckpointPersistDeps
} from './shutdown-checkpoint-persist'

function makeDeps(
  overrides: Partial<ShutdownCheckpointPersistDeps> = {}
): ShutdownCheckpointPersistDeps {
  return {
    shouldCaptureSession: () => true,
    captureTerminalBuffers: vi.fn(),
    captureSleepingAgentSessions: vi.fn(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checkpoint forwards snapshots to stageBeforeUnloadSync without reading them, and the assertions compare this exact partial shape.
    buildSessionSnapshots: () => [{ state: { activeTabId: 't1' } }] as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checkpoint forwards the UI patch to stageBeforeUnloadSync without reading it, and the assertions compare this exact opaque value.
    buildUiPatch: () => ({ activeView: 'workspace' }) as never,
    hasDirtyOpenFiles: () => false,
    isDegradableShutdownInProgress: () => true,
    stageBeforeUnloadSync: vi.fn(),
    ...overrides
  }
}

describe('createShutdownCheckpointPersist', () => {
  it('does not fail the checkpoint when the sleeping-agent quit capture throws (STA-5505)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const deps = makeDeps({
      captureSleepingAgentSessions: () => {
        throw new Error('capture exploded')
      }
    })

    expect(createShutdownCheckpointPersist(deps).run).not.toThrow()
    // Keep staging the full snapshot; weaker done-pane resume records must not block an update.
    expect(deps.stageBeforeUnloadSync).toHaveBeenCalledWith({
      sessions: [{ state: { activeTabId: 't1' } }],
      ui: { activeView: 'workspace' }
    })
    vi.restoreAllMocks()
  })

  it('stages the full snapshot when a retry after a transient staging failure succeeds', () => {
    let calls = 0
    const stageBeforeUnloadSync = vi.fn(() => {
      calls += 1
      if (calls === 1) {
        throw new Error('transient staging failure')
      }
    })
    const { run: persist } = createShutdownCheckpointPersist(makeDeps({ stageBeforeUnloadSync }))

    expect(persist).toThrow('transient staging failure')
    expect(persist).not.toThrow()
    expect(stageBeforeUnloadSync).toHaveBeenLastCalledWith({
      sessions: [{ state: { activeTabId: 't1' } }],
      ui: { activeView: 'workspace' }
    })
  })

  it('fails the checkpoint when even durable-only staging throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const deps = makeDeps({
      buildSessionSnapshots: () => {
        throw new Error('snapshot build failed')
      },
      stageBeforeUnloadSync: vi.fn(() => {
        throw new Error('durable staging failed')
      })
    })

    expect(createShutdownCheckpointPersist(deps).run).toThrow('durable staging failed')
    vi.restoreAllMocks()
  })

  it('keeps the durable-session fallback for snapshot build failures', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const deps = makeDeps({
      buildSessionSnapshots: () => {
        throw new Error('snapshot build failed')
      }
    })

    expect(createShutdownCheckpointPersist(deps).run).not.toThrow()
    expect(deps.stageBeforeUnloadSync).toHaveBeenCalledTimes(1)
    expect(deps.stageBeforeUnloadSync).toHaveBeenCalledWith({
      sessions: [],
      ui: { activeView: 'workspace' }
    })
    vi.restoreAllMocks()
  })

  it('rethrows snapshot build failures when dirty editor buffers exist', () => {
    const deps = makeDeps({
      hasDirtyOpenFiles: () => true,
      buildSessionSnapshots: () => {
        throw new Error('snapshot build failed')
      }
    })

    expect(createShutdownCheckpointPersist(deps).run).toThrow('snapshot build failed')
    expect(deps.stageBeforeUnloadSync).not.toHaveBeenCalled()
  })

  it('rolls back staged overlay patches when an async checkpoint attempt is abandoned', () => {
    const rollback = vi.fn()
    const entries = [{ environmentId: 'env-1', patch: { draftsSet: {} } }]
    const persist = createShutdownCheckpointPersist(
      makeDeps({ collectPureClientOverlays: () => ({ entries, rollback }) })
    )
    persist.run()
    expect(rollback).not.toHaveBeenCalled()
    persist.abandonAttempt()
    expect(rollback).toHaveBeenCalledTimes(1)
  })
})
