// A start takes the spawn lease of the list its workspace names, on the Home it runs in: a teammate's
// own start is never refused by, nor wakes, the owner's sleep of the Home (worktree-terminal-sleep-key.ts).
import { expect, it, vi } from 'vitest'
import * as telemetry from '../../../telemetry/client'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { clearHostQuitPending, markHostQuitPending } from '../../../host/host-shutdown-state'
import { LocalPtyHostShuttingDownError } from '../provider/local-startup-promises'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import { runPtySpawn } from './spawn-operation'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'

it('cannot steal a plain restore binding after the worktree lease yields', async () => {
  const windowOwnership = new WindowOwnershipService()
  let held = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore is refused at the worktree lease boundary.
  const deps = {
    runtime: {
      parts: {
        window: { windowOwnership },
        ptyHost: {
          acquireWorktreeTerminalSpawn: async () => {
            held = false
            return () => {}
          }
        }
      }
    },
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => '/'
  } as unknown as PtyRuntimeControllerDeps
  const state = createRuntimePtySpawnState(deps, {
    cols: 80,
    rows: 24,
    worktreeId: 'folder:f-1',
    sessionId: 'saved'
  })
  const validateAttach = () => {
    if (!held) {
      throw new Error('terminal_pane_owner_changed')
    }
  }
  await expect(
    runPtySpawn({
      state,
      prepare: async () => {},
      adoption: () => ({ renderer: true, validateAttach }),
      facts: () => ({ sessionId: 'saved', paneKey: null, validateDispatch: validateAttach }),
      commit: async () => {
        throw new Error('unreachable')
      }
    })
  ).rejects.toThrow('terminal_pane_owner_changed')
  expect(windowOwnership.hasPtyBinding('saved')).toBe(false)
})

function freshSpawnState() {
  const windowOwnership = new WindowOwnershipService()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these starts stop before reaching the provider.
  const deps = {
    runtime: {
      parts: {
        window: { windowOwnership },
        registry: { beginPtyRegistration: () => ({}), cancelPendingPtyRegistration: () => {} },
        resume: {},
        output: { getPtyOutputSequence: () => 0 },
        ptyHost: {
          acquireWorktreeTerminalSpawn: async () => () => {},
          ptyExecutionContexts: { prepare: () => undefined }
        }
      }
    },
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => '/'
  } as unknown as PtyRuntimeControllerDeps
  const state = createRuntimePtySpawnState(deps, { cols: 80, rows: 24, worktreeId: 'folder:f-1' })
  return { state, windowOwnership }
}

it('leaves no minted binding after a pending quit cancels dispatch and is vetoed', async () => {
  const { state, windowOwnership } = freshSpawnState()
  try {
    await expect(
      runPtySpawn({
        state,
        prepare: async () => {
          state.ownsNewIncarnation = true
          state.effectiveSessionAppId = 'canceled'
          markHostQuitPending()
        },
        facts: () => ({ sessionId: 'canceled', paneKey: null }),
        commit: async () => {
          throw new Error('unreachable')
        }
      })
    ).rejects.toBeInstanceOf(LocalPtyHostShuttingDownError)
  } finally {
    clearHostQuitPending()
  }
  expect(windowOwnership.hasPtyBinding('canceled')).toBe(false)
})

it('reports a refused resume before a terminal can publish a launch token', async () => {
  const { state } = freshSpawnState()
  state.args.launchAgent = 'claude'
  state.args.resumeProviderSession = {
    key: 'session_id',
    id: 'saved',
    transcriptPath: '/a/projects/x/saved.jsonl'
  }
  const settings = getDefaultSettings('/test')
  settings.claudeManagedAccounts = ['a', 'b'].map((id) => ({
    id,
    email: `${id}@example.test`,
    managedAuthPath: `/${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    authMethod: 'subscription-oauth'
  }))
  const store = vi
    .spyOn(telemetry, 'sessionStartStore')
    .mockReturnValue({ getSettings: () => settings, updateSettings: () => settings })
  const consent = vi.spyOn(telemetry, 'isTelemetryEnabled').mockReturnValue(true)
  const capture = vi.spyOn(telemetry, 'track').mockReturnValue(true)
  try {
    const failure = Object.assign(new Error('signed out'), { reason: 'signed_out' })
    await expect(
      runPtySpawn({
        state,
        prepare: async () => {
          throw failure
        },
        facts: () => ({ sessionId: 'saved', paneKey: null }),
        commit: async () => {
          throw new Error('unreachable')
        }
      })
    ).rejects.toBe(failure)
    expect(
      capture.mock.calls.find(([name]) => name === 'existing_session_started')?.[1]
    ).toMatchObject({ surface: 'terminal', ran_on: 'not_started', reason: 'signed_out' })
  } finally {
    capture.mockRestore()
    consent.mockRestore()
    store.mockRestore()
  }
})
