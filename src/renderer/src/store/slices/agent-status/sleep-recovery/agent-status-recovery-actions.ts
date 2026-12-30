import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { sleepingAgentRecordIndex } from '../../../terminals/sleep/sleeping-agent-record-index'

import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusSlice } from '../contracts/agent-status-slice-contract'
import type { AgentStatusRuntime } from '../status-ownership/agent-status-runtime'
import { collectSleepingAgentSessionRecordsForWorktree } from './agent-status-recovery-collection'
import { removeSleepingRecordsReplacedByManualWorktreeSleep } from './agent-status-sleeping-records'
import { capturedResumeRecord } from '../../../../../../shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import { isWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { getLaunchConfigForEntry } from '../launch-config/agent-status-launch-config'
import {
  findAgentPaneWorktreeId,
  findTabForAgentEntry
} from '../pane-authority/agent-status-pane-key-tab-binding'

export function createAgentStatusRecoveryActions(
  runtime: AgentStatusRuntime
): Pick<
  AgentStatusSlice,
  | 'captureSleepingAgentSessionsByWorktree'
  | 'captureAllSleepingAgentSessions'
  | 'clearSleepingAgentSession'
  | 'rememberSleepingAgentSession'
  | 'clearSleepingAgentSessionsByPaneKey'
  | 'clearSleepingAgentSessionsByWorktree'
  | 'pruneSleepingAgentSessions'
> {
  const { set, clearSleepingAgentSessionsByPaneKey } = runtime
  return {
    captureSleepingAgentSessionsByWorktree: (worktreeId, paneKeys) => {
      set((s) => {
        const records = collectSleepingAgentSessionRecordsForWorktree(s, worktreeId, {
          paneKeys,
          captureMode: 'manual-worktree-sleep'
        })
        const replaced = removeSleepingRecordsReplacedByManualWorktreeSleep(
          s.sleepingAgentSessionsByPaneKey,
          worktreeId,
          paneKeys,
          records
        )
        const updates = new Map<string, SleepingAgentSessionRecord>()
        let changed = replaced.changed
        for (const record of Object.values(records)) {
          if ((updates.get(record.paneKey) ?? replaced.records[record.paneKey]) !== record) {
            updates.set(record.paneKey, record)
            changed = true
          }
        }
        return changed
          ? {
              sleepingAgentSessionsByPaneKey: replaceRecordEntries(replaced.records, updates)
            }
          : s
      })
    },

    captureAllSleepingAgentSessions: (mode) => {
      set((s) => {
        const capturedAt = Date.now()
        const updates = new Map<string, SleepingAgentSessionRecord>()
        let changed = false
        for (const entry of Array.from(s.agentStatusByPaneKey.values())) {
          // Why: do not re-create a record the activation sweep cleared as stale; no pane can resume it (#23391).
          if (
            mode === 'periodic' &&
            !s.sleepingAgentSessionsByPaneKey[entry.paneKey] &&
            entry.state !== 'done' &&
            capturedAt - entry.updatedAt > AGENT_STATUS_STALE_AFTER_MS &&
            !findAgentPaneWorktreeId(s, entry.paneKey)
          ) {
            continue
          }
          const record = capturedResumeRecord({
            entry,
            existing: updates.get(entry.paneKey) ?? s.sleepingAgentSessionsByPaneKey[entry.paneKey],
            mode,
            capturedAt,
            worktreeIdOf: () => entry.worktreeId ?? findAgentPaneWorktreeId(s, entry.paneKey),
            tabOf: (worktreeId) => findTabForAgentEntry(s, worktreeId, entry),
            launchConfigOf: () => getLaunchConfigForEntry(s, entry),
            // Why the shell check: a witnessed exit cleared the record; the agent's last status must not restore it.
            keepsFinishedSession:
              isMirroredPaneKey(entry.paneKey) &&
              !s.paneForegroundAgentByPaneKey[entry.paneKey]?.shellForeground
          })
          if (record) {
            updates.set(record.paneKey, record)
            changed = true
          }
        }
        return changed
          ? {
              sleepingAgentSessionsByPaneKey: replaceRecordEntries(
                s.sleepingAgentSessionsByPaneKey,
                updates
              )
            }
          : s
      })
    },

    clearSleepingAgentSession: (paneKey) => clearSleepingAgentSessionsByPaneKey([paneKey]),

    rememberSleepingAgentSession: (record, replaces) => {
      set((s) =>
        s.sleepingAgentSessionsByPaneKey[record.paneKey] !== replaces
          ? s
          : {
              sleepingAgentSessionsByPaneKey: replaceRecordEntries(
                s.sleepingAgentSessionsByPaneKey,
                [[record.paneKey, record]]
              )
            }
      )
    },
    clearSleepingAgentSessionsByPaneKey,

    clearSleepingAgentSessionsByWorktree: (worktreeId) => {
      set((s) => {
        let changed = false
        const removed: string[] = []
        for (const [paneKey, record] of sleepingAgentRecordIndex.entries(
          s.sleepingAgentSessionsByPaneKey,
          worktreeId
        )) {
          if (record.worktreeId === worktreeId) {
            changed = true
            removed.push(paneKey)
          }
        }
        if (!changed) {
          return s
        }
        const nextLaunch =
          removed.length > 0 ? { ...s.agentLaunchConfigByPaneKey } : s.agentLaunchConfigByPaneKey
        for (const paneKey of removed) {
          delete nextLaunch[paneKey]
        }
        return {
          sleepingAgentSessionsByPaneKey: replaceRecordEntries<SleepingAgentSessionRecord>(
            s.sleepingAgentSessionsByPaneKey,
            removed.map((key) => [key, null] as const)
          ),
          ...(nextLaunch !== s.agentLaunchConfigByPaneKey
            ? { agentLaunchConfigByPaneKey: nextLaunch }
            : {})
        }
      })
    },

    pruneSleepingAgentSessions: (validWorktreeIds) => {
      set((s) => {
        let changed = false
        const removed: string[] = []
        for (const [paneKey, record] of Object.entries(s.sleepingAgentSessionsByPaneKey)) {
          if (!validWorktreeIds.has(record.worktreeId)) {
            changed = true
            removed.push(paneKey)
          }
        }
        if (!changed) {
          return s
        }
        const nextLaunch =
          removed.length > 0 ? { ...s.agentLaunchConfigByPaneKey } : s.agentLaunchConfigByPaneKey
        for (const paneKey of removed) {
          delete nextLaunch[paneKey]
        }
        return {
          sleepingAgentSessionsByPaneKey: replaceRecordEntries<SleepingAgentSessionRecord>(
            s.sleepingAgentSessionsByPaneKey,
            removed.map((key) => [key, null] as const)
          ),
          ...(nextLaunch !== s.agentLaunchConfigByPaneKey
            ? { agentLaunchConfigByPaneKey: nextLaunch }
            : {})
        }
      })
    }
  }
}

/** A pane mirroring a host's tab; its statuses arrive as host frames, not through the live path. */
function isMirroredPaneKey(paneKey: string): boolean {
  const tabId = parsePaneKey(paneKey)?.tabId
  return tabId !== undefined && isWebTerminalSurfaceTabId(tabId)
}
