import { buildAutomationRrule } from '../../../../../shared/automations/scheduling/automation-schedule-occurrences'
import { automationLaunchInputs } from '../../../../../shared/automations/launch/automation-launch-choices'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import type {
  AutomationPrecheck,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  hasExtraAgentArgs,
  parseExtraAgentArgs
} from '../../../../../shared/agent-launch/startup/automation-extra-agent-args'
import type { AutomationDraft } from './AutomationEditorDialog'
import { extraAgentArgsErrorText } from './automation-extra-agent-args-error-copy'

export const AUTOMATION_DEFAULT_TIME = '09:00'

export function getDefaultWorktree(worktrees: readonly Worktree[]): Worktree | null {
  return worktrees.find((worktree) => worktree.isMainWorktree) ?? worktrees[0] ?? null
}

export function formatTimeInput(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function parseDraftTime(time: string): { hour: number; minute: number } {
  const [rawHour, rawMinute] = time.split(':').map((part) => Number(part))
  return {
    hour: Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : 9,
    minute: Number.isInteger(rawMinute) && rawMinute >= 0 && rawMinute <= 59 ? rawMinute : 0
  }
}

export function buildDraftPrecheck(draft: AutomationDraft): AutomationPrecheck | null {
  const command = draft.precheckCommand.trim()
  if (!command) {
    return null
  }
  const rawTimeout = Number(draft.precheckTimeoutSeconds)
  return {
    command,
    timeoutSeconds: Number.isFinite(rawTimeout) ? rawTimeout : 60
  }
}

/** The schedule fields every save sends, in this computer's time zone. */
export function buildDraftSchedule(
  draft: Pick<AutomationDraft, 'preset' | 'customSchedule' | 'dayOfWeek' | 'missedRunGraceMinutes'>,
  time: { hour: number; minute: number }
): { timezone: string; rrule: string; missedRunGraceMinutes: number } {
  const rawGrace = Number(draft.missedRunGraceMinutes)
  return {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    rrule:
      draft.preset === 'custom'
        ? draft.customSchedule.trim()
        : buildAutomationRrule({
            preset: draft.preset,
            hour: time.hour,
            minute: time.minute,
            dayOfWeek: Number(draft.dayOfWeek)
          }),
    missedRunGraceMinutes: Number.isFinite(rawGrace) ? Math.max(0, rawGrace) : 720
  }
}

export function getAgentLabel(agentId: string): string {
  return getAgentCatalog().find((agent) => agent.id === agentId)?.label ?? agentId
}

/** The field's error, or null when the draft's extras can be saved. */
export function getDraftExtraAgentArgsError(
  draft: Pick<AutomationDraft, 'agentId' | 'extraAgentArgs' | 'surface'>
): string | null {
  if (draft.surface === 'chat' || !hasExtraAgentArgs(draft.extraAgentArgs)) {
    return null
  }
  const parsed = parseExtraAgentArgs({
    agent: draft.agentId,
    extraAgentArgs: draft.extraAgentArgs
  })
  return parsed.ok ? null : extraAgentArgsErrorText(parsed)
}

/** Reuse can't carry extras; the field offers a switch instead of flipping it silently. */
export function draftExtraAgentArgsNeedFreshSession(
  draft: Pick<
    AutomationDraft,
    | 'agentId'
    | 'extraAgentArgs'
    | 'reuseSession'
    | 'workspaceMode'
    | 'surface'
    | 'launchPreferences'
    | 'agentArgs'
  >
): boolean {
  const views = automationLaunchInputs(draft.agentId, draft)
  const choices = draft.surface === 'chat' ? views.chatSessionOptions : views.sessionOptions
  const consumed =
    Object.keys(choices ?? {}).length > 0 ||
    (draft.surface !== 'chat' &&
      (draft.agentArgs !== undefined || hasExtraAgentArgs(draft.extraAgentArgs)))
  return consumed && draft.workspaceMode === 'existing' && draft.reuseSession
}

/** The missed-run grace and run-session close the user changed. */
export function editedRunPolicy(
  draft: Pick<AutomationDraft, 'runSessionClose'>,
  edited: (key: 'missedRunGraceMinutes' | 'runSessionClose') => boolean,
  missedRunGraceMinutes: number
): Pick<AutomationUpdateInput, 'missedRunGraceMinutes' | 'runSessionClose'> {
  return {
    ...(edited('missedRunGraceMinutes') ? { missedRunGraceMinutes } : {}),
    ...(edited('runSessionClose') ? { runSessionClose: draft.runSessionClose } : {})
  }
}
