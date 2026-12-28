import type { ExactTerminalStopResult } from '../../../../../shared/rpc-contract/terminal/terminal-rpc-results'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { shutdownBufferCaptures } from '@/store/terminals/sleep/shutdown-buffer-captures'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { collectSleepingAgentSessionRecordsForWorktree } from '../../slices/agent-status/sleep-recovery/agent-status-recovery-collection'
import type { AgentStatusWorktreeShutdownReason } from '../../slices/agent-status/contracts/agent-status-contract'
import type { TerminalSlice } from '../terminal-state'
import { equalStringSets, sortedUniquePtyIds } from '../pty/terminal-pty-identities'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { resolveTerminalTeardownOwner } from './terminal-teardown-owner'
import { createTerminalShutdownGuardController } from './terminal-shutdown-guards'
import { commitTerminalShutdownState } from './terminal-shutdown-state'
import { recordPaneSleepThroughLayoutOwner } from './terminal-sleep-layout-owner'
import type { AppStoreGet, AppStoreSet } from '../../types'
import type { WorkspaceSleepHost } from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

function ranOnAnyHost(ptyId: string, hosts: readonly WorkspaceSleepHost[] = []): boolean {
  const ptyHost = getPtyExecutionHost(ptyId)
  const remote = ptyHost === 'foreign' || parseExecutionHostId(ptyHost)?.kind === 'runtime'
  return hosts.some((host) =>
    host.kind === 'environment'
      ? ptyHost === toRuntimeExecutionHostId(host.environmentId)
      : !remote && (!host.hostId || host.hostId === (ptyHost ?? LOCAL_EXECUTION_HOST_ID))
  )
}

export function createTerminalShutdownActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'shutdownWorktreeTerminals'> {
  return {
    shutdownWorktreeTerminals: async (worktreeId, opts) => {
      const keepIdentifiers = opts?.keepIdentifiers ?? false
      const shutdownReason: AgentStatusWorktreeShutdownReason =
        opts?.shutdownReason ?? (keepIdentifiers ? 'manual-sleep' : 'remove-worktree')
      const tabs = get().tabsByWorktree[worktreeId] ?? []
      const rendererShutdownPtyIds = sortedUniquePtyIds(
        tabs.flatMap((tab) => get().ptyIdsByTabId[tab.id] ?? [])
      )
      const expectedRuntimePtyIds = sortedUniquePtyIds(opts?.expectedRuntimePtyIds)
      const hostStop = opts?.hostStop
      const backendOwnsPtyTeardown = opts?.backendOwnsPtyTeardown === true || hostStop !== undefined
      const teardownOwner = resolveTerminalTeardownOwner(
        resolveTerminalPtyOwner(get(), worktreeId),
        rendererShutdownPtyIds
      )
      // Unknown owners must not lose bindings while agents run unseen and wake twins; backend-owned teardown already stopped them.
      if (teardownOwner.kind === 'refused' && !backendOwnsPtyTeardown) {
        console.warn('[terminal-shutdown] refusing teardown: terminal owner is ambiguous', {
          worktreeId,
          shutdownReason
        })
        throw new Error(teardownOwner.reason)
      }
      const runtimeEnvironmentId =
        teardownOwner.kind === 'resolved' ? teardownOwner.runtimeEnvironmentId : null
      // Only renderer-bound ids emit pane exit callbacks; raw RPC handles never enter this guard.
      const exitGuardPtyIds = rendererShutdownPtyIds
      // Main records a sleep it runs; the window takes main's records from its answer below.
      let sleepingAgentSessionRecords: Record<string, SleepingAgentSessionRecord> =
        keepIdentifiers && !hostStop
          ? collectSleepingAgentSessionRecordsForWorktree(get(), worktreeId, {
              paneKeys: opts?.sleepingPaneKeys,
              ...(shutdownReason === 'manual-sleep'
                ? { captureMode: 'manual-worktree-sleep' }
                : {}),
              ...(shutdownReason === 'auto-hibernate-completed-agent'
                ? { captureMode: 'completed-agent-hibernation' }
                : {})
            })
          : {}
      const guards = createTerminalShutdownGuardController({
        worktreeId,
        exitGuardPtyIds,
        get,
        keepIdentifiers,
        rendererShutdownPtyIds,
        preserveWorkspace: opts?.preserveWorkspace,
        runtimeOwnsRemotePtys: runtimeEnvironmentId !== null,
        set,
        tabs
      })

      // Capture before kill; capture() can publish layout changes consumed by the final commit.
      if (keepIdentifiers) {
        for (const tab of tabs) {
          const capture = shutdownBufferCaptures.get(tab.id)
          if (capture) {
            try {
              capture({ includeLocalBuffers: false })
            } catch {
              // One unavailable pane must not block capture of the rest of the worktree.
            }
          }
        }
      }

      if (expectedRuntimePtyIds.length === 0) {
        guards.markShutdownPending()
        guards.unregisterHandlers()
        try {
          opts?.onAdmitted?.()
          if (hostStop) {
            // Main stops a sleep's terminals; its answer settles the guards installed above.
            const stop = await hostStop
            if (stop.failed) {
              guards.settlePartialRendererStop([
                ...new Set([
                  ...stop.stoppedPtyIds,
                  ...rendererShutdownPtyIds.filter((id) => ranOnAnyHost(id, stop.stoppedHosts))
                ])
              ])
              throw new Error('host_terminal_stop_failed')
            }
            sleepingAgentSessionRecords = Object.fromEntries(
              (stop.records ?? []).map((record) => [record.paneKey, record])
            )
          } else {
            if (runtimeEnvironmentId && !backendOwnsPtyTeardown) {
              // Backend ownership is opt-in; the owner RPC prevents remote PTY leaks.
              await callRuntimeRpc(
                { kind: 'environment', environmentId: runtimeEnvironmentId },
                'terminal.stop',
                { worktree: toRuntimeWorktreeSelector(worktreeId) },
                { timeoutMs: 15_000 }
              )
            }
            // Renderer teardown waits for the owner RPC so failures leave bindings retryable.
            const rendererStop = await guards.stopRendererPtys()
            const preserve = opts?.preserveWorkspace?.()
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
      } else {
        if (!runtimeEnvironmentId) {
          throw new Error('missing_runtime_for_exact_terminal_stop')
        }
        guards.markShutdownPending()
        guards.unregisterHandlers()
        let stopResult: ExactTerminalStopResult
        try {
          stopResult = await callRuntimeRpc(
            { kind: 'environment', environmentId: runtimeEnvironmentId },
            'terminal.stopExact',
            {
              worktree: toRuntimeWorktreeSelector(worktreeId),
              expectedPtyIds: expectedRuntimePtyIds,
              keepHistory: keepIdentifiers
            },
            { timeoutMs: 15_000 }
          )
        } catch (error) {
          guards.rollbackShutdown()
          throw error
        }
        const stoppedPtyIds = sortedUniquePtyIds(stopResult.stoppedPtyIds)
        const livePtyIds = sortedUniquePtyIds(stopResult.livePtyIds)
        if (
          !equalStringSets(stoppedPtyIds, expectedRuntimePtyIds) ||
          !equalStringSets(livePtyIds, expectedRuntimePtyIds)
        ) {
          guards.rollbackShutdown()
          throw new Error('exact_terminal_stop_mismatch')
        }
        if (stopResult.postStopVerified !== true) {
          guards.rollbackShutdown()
          throw new Error(stopResult.postStopFailure ?? 'exact_terminal_stop_unverified')
        }
        try {
          const rendererStop = await guards.stopRendererPtys()
          if (rendererStop.failure) {
            guards.settlePartialRendererStop(rendererStop.stoppedPtyIds)
            throw rendererStop.failure.reason
          }
        } catch (error) {
          if (!guards.wasPartialRendererStopSettled()) {
            guards.rollbackShutdown()
          }
          throw error
        }
      }

      guards.commitHandlerSnapshots()
      // Main records a sleep's resumes once the terminals stopped (none on removal).
      if (!hostStop) {
        recordPaneSleepThroughLayoutOwner(get(), worktreeId, sleepingAgentSessionRecords)
      }
      commitTerminalShutdownState({
        exitGuardPtyIds,
        get,
        keepIdentifiers,
        set,
        shutdownReason,
        sleepingAgentSessionRecords,
        sleepingPaneKeys: opts?.sleepingPaneKeys,
        tabs,
        worktreeId
      })
    }
  }
}
