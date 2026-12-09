import { useAppStore } from '@/store'
import {
  structuredAgentSessionTargetForHost,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { collectTabPtyIds } from './running-terminal-close-guard'
import { probePtyRunningWork } from './pty-running-work-probe'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'

/** Bound quit probes to 1.5s; expiry prompts because an unanswered SSH host is unverifiable, never proof remote work stopped. */
export const WINDOW_CLOSE_PROBE_TIMEOUT_MS = 1_500

export type WindowCloseRunningWork =
  | { kind: 'none' }
  | { kind: 'running' }
  /** A remote execution host could not be observed, so its work may still be live. */
  | { kind: 'unverifiable' }

function hasRunningChat(): boolean {
  const state = useAppStore.getState()
  const legacyTargets = new Map<string, ReturnType<typeof structuredAgentSessionTargetForTab>>()
  for (const tabs of ownWorkspaceValues(state.unifiedTabsByWorktree)) {
    for (const tab of tabs ?? []) {
      if (tab.contentType !== 'agent-session') {
        continue
      }
      let target
      if (tab.executionHostId != null) {
        target = structuredAgentSessionTargetForHost(tab.executionHostId)
      } else {
        if (!legacyTargets.has(tab.worktreeId)) {
          legacyTargets.set(tab.worktreeId, structuredAgentSessionTargetForTab(state, tab))
        }
        target = legacyTargets.get(tab.worktreeId)
      }
      if (!target) {
        continue
      }
      const feed = getStructuredAgentSessionStatusFeed(target)
      const status = feed.getSnapshot().get(tab.entityId)?.status
      if (
        feed.getSessionObservation(tab.entityId) === 'live' &&
        (status === 'working' || status === 'attention')
      ) {
        return true
      }
    }
  }
  return false
}

/** Quit and the running-work opt-out consent to local process termination (#524); warn for SSH relay work that may die after detach grace, including unverifiable hosts. Paired runtimes retain terminals across window close and quit (#29916), and local probe failures have no transport ambiguity. */
export async function assessWindowCloseRunningWork(params: {
  isQuitting: boolean
}): Promise<WindowCloseRunningWork> {
  const state = useAppStore.getState()
  const remoteWorkOnly =
    params.isQuitting || state.settings?.skipCloseTerminalWithRunningProcessConfirm === true
  const ptyIds = new Set(
    ownWorkspaceValues(state.tabsByWorktree)
      .flatMap((worktreeTabs) => worktreeTabs ?? [])
      .flatMap((tab) => collectTabPtyIds(state, tab.id))
  )
  const candidatePtyIds = [...ptyIds].filter((ptyId) =>
    remoteWorkOnly ? parseAppSshPtyId(ptyId) !== null : !isRemoteRuntimePtyId(ptyId)
  )
  const probes = candidatePtyIds.length
    ? await probePtyRunningWork(candidatePtyIds, { timeoutMs: WINDOW_CLOSE_PROBE_TIMEOUT_MS })
    : []
  if (probes.some((probe) => probe.verdict === 'live') || (!remoteWorkOnly && hasRunningChat())) {
    return { kind: 'running' }
  }
  if (probes.some((probe) => probe.remote && probe.verdict === 'unverifiable')) {
    return { kind: 'unverifiable' }
  }
  return { kind: 'none' }
}
