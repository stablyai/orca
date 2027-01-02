import { buildAutomationRrule } from '#shared/automations/scheduling/automation-schedule-occurrences'
import { automationLaunchInputs } from '#shared/automations/launch/automation-launch-choices'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { Automation, AutomationPrecheck } from '#shared/automations/automation-definition'
import type { Worktree } from '#shared/worktree/types'
import {
  hasExtraAgentArgs,
  parseExtraAgentArgs
} from '#shared/agent-launch/startup/automation-extra-agent-args'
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

/** With the reread automation, an unedited part keeps its saved value so another client's change survives. */
export function buildDraftPrecheck(
  draft: AutomationDraft,
  draftAtOpen: AutomationDraft | null = null,
  current: Pick<Automation, 'precheck'> | null = null
): AutomationPrecheck | null {
  const saved = current?.precheck ?? null
  const { edited } = current ? draftEdits(draft, draftAtOpen) : { edited: () => true }
  const command = edited('precheckCommand') ? draft.precheckCommand.trim() : saved?.command
  if (!command) {
    return null
  }
  if (saved && !edited('precheckTimeoutSeconds')) {
    return { command, timeoutSeconds: saved.timeoutSeconds }
  }
  const rawTimeout = Number(draft.precheckTimeoutSeconds)
  return {
    command,
    timeoutSeconds: Number.isFinite(rawTimeout) ? rawTimeout : 60
  }
}

/** What changed since the editor opened; with no opened draft, every field counts as changed. */
export function draftEdits(
  draft: AutomationDraft,
  draftAtOpen: AutomationDraft | null
): { edited: (key: keyof AutomationDraft) => boolean; scheduleEdited: boolean } {
  const edited = (key: keyof AutomationDraft): boolean =>
    !draftAtOpen || draft[key] !== draftAtOpen[key]
  // Fields the chosen preset ignores can hold leftovers from browsing other presets.
  const minuteOf = (time: string): string => time.split(':')[1] ?? ''
  const timeEdited =
    draft.preset === 'hourly'
      ? !draftAtOpen || minuteOf(draft.time) !== minuteOf(draftAtOpen.time)
      : draft.preset !== 'custom' && edited('time')
  // Picking a schedule clears the warning, which confirms the shown preset even when it looks unchanged.
  const scheduleEdited =
    edited('scheduleWarning') ||
    edited('preset') ||
    timeEdited ||
    (draft.preset === 'weekly' && edited('dayOfWeek')) ||
    (draft.preset === 'custom' && edited('customSchedule'))
  return { edited, scheduleEdited }
}

/** The rule and grace a save sends, plus this computer's zone for a new schedule. */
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

/** The field's error, or null when the draft's extras can be saved. */
export function getDraftExtraAgentArgsError(
  draft: Pick<AutomationDraft, 'agentId' | 'extraAgentArgs' | 'surface'>
): string | null {
  if (
    draft.surface === 'chat' ||
    !isTuiAgent(draft.agentId) ||
    !hasExtraAgentArgs(draft.extraAgentArgs)
  ) {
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
): boolean | undefined {
  if (!isTuiAgent(draft.agentId)) {
    return false
  }
  const views = automationLaunchInputs(draft.agentId, draft)
  const choices = draft.surface === 'chat' ? views.chatSessionOptions : views.sessionOptions
  const consumed =
    Object.keys(choices ?? {}).length > 0 ||
    (draft.surface !== 'chat' &&
      (Boolean(draft.agentArgs) || hasExtraAgentArgs(draft.extraAgentArgs)))
  return consumed && draft.workspaceMode === 'existing' && draft.reuseSession
}

/** Instructions that somebody saved while this draft was open and that saving it would replace; null without any. */
export function changedSavedPrompt(
  draft: AutomationDraft,
  draftAtOpen: AutomationDraft | null,
  saved: Pick<Automation, 'prompt'> | undefined
): string | null {
  const opened = draftAtOpen?.prompt
  return saved &&
    opened !== undefined &&
    saved.prompt !== opened &&
    draft.prompt !== opened &&
    draft.prompt !== saved.prompt
    ? saved.prompt
    : null
}
