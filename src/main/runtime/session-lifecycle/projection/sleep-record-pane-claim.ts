import type { PaneResumeStartup, PaneSleepWakeDecision } from './pane-owned-resume'
import {
  isPaneSleepRecord,
  type AgentProviderSessionMetadata,
  type SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { isAccountOnlyLaunchConfig } from '#shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { track } from '../../../telemetry/client'

export function isSavedResumeRefused(
  result: RuntimeTerminalCreate,
  expected:
    | { launchAgent?: string; resumeProviderSession?: AgentProviderSessionMetadata }
    | undefined
): boolean {
  const decision = result.savedResumeDecision
  return (
    !result.isReattach &&
    result.agentSessionDisposition !== 'adopted' &&
    decision !== undefined &&
    decision.agent === expected?.launchAgent &&
    decision.verdict !== 'admitted' &&
    decision.verdict === result.agentResumeRefused &&
    agentProviderSessionsEqual(
      decision.agent,
      decision.providerSession,
      expected?.resumeProviderSession
    )
  )
}

/** An older window capture of a still-running agent, which no pane has claimed yet. */
export function isUnclaimedRunningSleepRecord(record: SleepingAgentSessionRecord): boolean {
  return record.origin === 'worktree-sleep' && record.state !== 'done'
}

/** The host's own pane-owned capture form (#11598), which no wake resumes a second time. */
function paneOwnedForm(record: SleepingAgentSessionRecord): SleepingAgentSessionRecord {
  return { ...record, state: 'done', restoreOnTabOpenOnly: true }
}

function sameRecord(a: SleepingAgentSessionRecord, b: SleepingAgentSessionRecord): boolean {
  return (
    a.origin === b.origin &&
    a.state === b.state &&
    a.capturedAt === b.capturedAt &&
    a.agent === b.agent &&
    agentProviderSessionsEqual(a.agent, a.providerSession, b.providerSession)
  )
}

type SessionEdit = (
  edit: (session: WorkspaceSessionState) => WorkspaceSessionState | null
) => Promise<void>

/** Claim durably before spawn so failed/lost PTYs retain resume flags. False on failed commit or changed/missing record; callers then open a shell. */
export async function claimSleepRecordForPane(
  commit: SessionEdit,
  record: SleepingAgentSessionRecord
): Promise<boolean> {
  const claimed = paneOwnedForm(record)
  let owned = false
  try {
    await commit((session) => {
      const stored = session.sleepingAgentSessionsByPaneKey?.[record.paneKey]
      // Same-pane overlapping opens resume together; a competing plain shell could win the pane and swallow the resume.
      if (stored && sameRecord(stored, claimed)) {
        owned = true
        return null
      }
      if (!stored || !sameRecord(stored, record)) {
        return null
      }
      owned = true
      return {
        ...session,
        sleepingAgentSessionsByPaneKey: {
          ...session.sleepingAgentSessionsByPaneKey,
          [record.paneKey]: claimed
        }
      }
    })
  } catch {
    return false
  }
  return owned
}

/** After main resumes the slept record, mark that same record live for wake display and crash recovery; leave any newer sleep capture intact. */
export async function markResumedRecordLive(
  commit: SessionEdit,
  paneKey: string,
  resumed: SleepingAgentSessionRecord
): Promise<void> {
  await commit((session) => {
    const stored = session.sleepingAgentSessionsByPaneKey?.[paneKey]
    if (!stored || !isPaneSleepRecord(stored) || !sameRecord(stored, resumed)) {
      return null
    }
    return {
      ...session,
      sleepingAgentSessionsByPaneKey: {
        ...session.sleepingAgentSessionsByPaneKey,
        [paneKey]: { ...stored, origin: 'live' }
      }
    }
  })
}

export function trackPaneResume(
  startup: PaneResumeStartup | Record<string, never> | undefined,
  onResume?: (terminal: RuntimeTerminalCreate) => void,
  sleepWake?: PaneSleepWakeDecision
) {
  const resume = startup && 'resumeClaim' in startup ? startup : null
  const claim = resume?.resumeClaim
  if (!claim && onResume) {
    // An automatic restart must never fall through to a shell or a fresh agent.
    throw new Error('reboot_resume_unavailable')
  }
  let sessionId: string | null = null
  function onPtyCreated(ptyId: string, result: RuntimeTerminalCreate): void {
    const fresh = !result.isReattach && result.agentSessionDisposition !== 'adopted'
    if (sleepWake && fresh) {
      const resumed =
        resume !== null &&
        !result.agentResumeRefused &&
        !result.agentResumeUnavailable &&
        agentProviderSessionsEqual(
          sleepWake.agent,
          // A followed conversation starts another session, but its decision names the saved one.
          result.resumeProviderSession && result.savedResumeDecision?.verdict === 'admitted'
            ? result.savedResumeDecision.providerSession
            : result.resumeProviderSession,
          resume.resumeProviderSession
        )
      const outcome =
        sleepWake.result !== 'resumed' ? sleepWake.result : resumed ? 'resumed' : 'shell_other'
      try {
        track('terminal_agent_wake_outcome', {
          result: outcome,
          agent_kind: tuiAgentToAgentKind(sleepWake.agent),
          saved_settings: !sleepWake.launchConfig
            ? 'none'
            : isAccountOnlyLaunchConfig(sleepWake.launchConfig)
              ? 'account_only'
              : 'full'
        })
      } catch {}
    }
    if (!claim) {
      return
    }
    if (isSavedResumeRefused(result, startup)) {
      claim.settleFailure(false)
      return
    }
    // The start may have followed the conversation to the session it moved to, under a claim of its own.
    const started = (fresh && result.resumeProviderSession) || resume?.resumeProviderSession
    if (started?.id === resume?.resumeProviderSession.id) {
      claim.bind(ptyId)
    } else {
      claim.settleFailure(false)
    }
    sessionId = started?.id ?? null
    if (fresh && !result.agentResumeRefused) {
      onResume?.(result)
    }
  }
  return {
    claim,
    onPtyCreated: claim || sleepWake ? onPtyCreated : undefined,
    sessionId: () => sessionId
  }
}
