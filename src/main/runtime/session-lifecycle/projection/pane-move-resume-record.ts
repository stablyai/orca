import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { sleepingRecordsEquivalentIgnoringCaptureTime } from '../../../../shared/agent-session/lifecycle/resume/agent-resume-record-equivalence'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  applyWorktreeSleepResumeRecords,
  type WorktreeSleepResumeCapture
} from '../../terminal/stop/worktree-sleep-resume-records'
import { storedPaneBindingIn } from './stored-pane-binding'

export type PaneMoveResumeRecordsHost = {
  getSessionHostId(worktreeId: string): WorkspaceSessionPartitionId
  inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T>
  commitSessionEdit(
    hostId: WorkspaceSessionPartitionId,
    edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
  ): Promise<void>
}

/** The resume record saved while a pane's agent moves, so a crash mid-move still resumes it. */
export class PaneMoveResumeRecords {
  constructor(private readonly host: PaneMoveResumeRecordsHost) {}

  /** Answers how to settle the record once the move is known to have worked or not. */
  async save(capture: WorktreeSleepResumeCapture, pty: RuntimePtyWorktreeRecord, paneKey: string) {
    const host = this.host.getSessionHostId(pty.worktreeId)
    const entry = capture.get(pty.ptyId)
    const record = entry?.records.find((row) => isEquivalentPaneKey(row.paneKey, paneKey))
    if (!record) {
      return null
    }
    let previous: typeof record | undefined
    let written = record
    const edit = (action: 'save' | 'live' | 'restore') =>
      this.host.inResumeRecordOrder(() =>
        this.host.commitSessionEdit(host, (layout) => {
          const records = { ...layout.sleepingAgentSessionsByPaneKey }
          const aliases = Object.keys(records).filter((key) => isEquivalentPaneKey(key, paneKey))
          if (aliases.length > 1) {
            return new Error('resume_conflict')
          }
          const key = aliases[0] ?? paneKey
          const saved = records[key]
          if (action !== 'save') {
            if (
              saved?.capturedAt !== written.capturedAt ||
              !sleepingRecordsEquivalentIgnoringCaptureTime(saved, {
                ...written,
                paneKey: saved.paneKey,
                tabId: saved.tabId
              })
            ) {
              return null
            }
            if (action === 'live') {
              records[key] = { ...saved, origin: 'live' }
            } else {
              delete records[key]
              if (previous) {
                records[key] = { ...previous, paneKey: key, tabId: parsePaneKey(key)?.tabId }
              }
            }
          } else {
            const pane = parsePaneKey(paneKey)!
            if (
              storedPaneBindingIn(layout, { ...pane, worktreeId: pty.worktreeId }) !== pty.ptyId
            ) {
              return new Error('resume_save_failed')
            }
            previous = saved
            if (saved && key !== paneKey) {
              delete records[key]
              records[paneKey] = { ...saved, paneKey, tabId: pane.tabId }
            }
            const one = new Map([[pty.ptyId, { ...entry, records: [record], retiredPaneKeys: [] }]])
            const next = applyWorktreeSleepResumeRecords(
              { ...layout, sleepingAgentSessionsByPaneKey: records },
              one,
              [pty.ptyId]
            )
            const updated = next?.sleepingAgentSessionsByPaneKey?.[paneKey]
            if (!updated) {
              return new Error('resume_save_failed')
            }
            written = updated
            return next
          }
          return { ...layout, sleepingAgentSessionsByPaneKey: records }
        })
      )
    await edit('save')
    return (verified: boolean) =>
      edit(verified ? 'live' : 'restore').catch((error) =>
        console.warn('[runtime] could not retire move recovery', error)
      )
  }
}
