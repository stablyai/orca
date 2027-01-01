import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { shutdownBufferCaptures } from '@/store/terminals/sleep/shutdown-buffer-captures'
import type { TerminalSlice } from '../terminal-state'
import { sortedUniquePtyIds } from '../pty/terminal-pty-identities'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { resolveTerminalTeardownOwner } from './terminal-teardown-owner'
import { createTerminalShutdownGuardController } from './terminal-shutdown-guards'
import { commitTerminalShutdownState } from './terminal-shutdown-state'
import type { AppStoreGet, AppStoreSet } from '../../types'

function captureBuffers(tabs: readonly TerminalTab[]): void {
  for (const tab of tabs) {
    try {
      shutdownBufferCaptures.get(tab.id)?.({ includeLocalBuffers: false })
    } catch {
      // One unavailable pane must not block capture of the rest of the worktree.
    }
  }
}

export function createTerminalShutdownActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'shutdownWorktreeTerminals'> {
  return {
    shutdownWorktreeTerminals: async (worktreeId, opts) => {
      const sleeps = opts.hostStop !== undefined
      const tabs = get().tabsByWorktree[worktreeId] ?? []
      // Only renderer-bound ids emit pane exit callbacks; raw RPC handles never enter the guards.
      const rendererShutdownPtyIds = sortedUniquePtyIds(
        tabs.flatMap((tab) => get().ptyIdsByTabId[tab.id] ?? [])
      )
      const teardownOwner = resolveTerminalTeardownOwner(
        resolveTerminalPtyOwner(get(), worktreeId),
        rendererShutdownPtyIds
      )
      const guards = createTerminalShutdownGuardController({
        worktreeId,
        exitGuardPtyIds: rendererShutdownPtyIds,
        get,
        keepIdentifiers: sleeps,
        rendererShutdownPtyIds,
        preserveWorkspace: opts.preserveWorkspace,
        runtimeOwnsRemotePtys:
          teardownOwner.kind === 'resolved' && teardownOwner.runtimeEnvironmentId !== null,
        set,
        tabs
      })
      if (sleeps) {
        // Capture before kill; capture() can publish layout changes consumed by the final commit.
        captureBuffers(tabs)
      }

      let sleepingAgentSessionRecords: Record<string, SleepingAgentSessionRecord> = {}
      guards.markShutdownPending()
      guards.unregisterHandlers()
      try {
        if (opts.hostStop) {
          // Main stops a sleep's terminals; its answer settles the guards installed above.
          const stop = await opts.hostStop
          if (stop.failed) {
            guards.settlePartialRendererStop([...stop.stoppedPtyIds])
            throw new Error('host_terminal_stop_failed')
          }
          sleepingAgentSessionRecords = Object.fromEntries(
            (stop.records ?? []).map((record) => [record.paneKey, record])
          )
        } else {
          const rendererStop = await guards.stopRendererPtys()
          const preserve = opts.preserveWorkspace()
          if (rendererStop.failure || preserve) {
            guards.settlePartialRendererStop(rendererStop.stoppedPtyIds, Boolean(preserve))
            // A retired pairing cannot retry. Finish releasing its VM without failing the successor.
            if (rendererStop.failure && preserve !== 'replaced') {
              throw rendererStop.failure.reason
            }
            return
          }
        }
      } catch (error) {
        if (!guards.wasPartialRendererStopSettled()) {
          guards.rollbackShutdown()
        }
        throw error
      }

      guards.commitHandlerSnapshots()
      commitTerminalShutdownState({
        exitGuardPtyIds: rendererShutdownPtyIds,
        get,
        keepIdentifiers: sleeps,
        set,
        sleepingAgentSessionRecords,
        tabs,
        worktreeId
      })
    }
  }
}
