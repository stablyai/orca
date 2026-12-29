// The live-terminal and active-task warning shown before a project's runtime changes.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ProjectRuntimeSessionSummary } from '@/lib/workspace/activity/repository-runtime-session-summary'

export function hasActiveRuntimeSessions(summary?: ProjectRuntimeSessionSummary): boolean {
  return (summary?.liveTerminalCount ?? 0) > 0 || (summary?.activeTaskCount ?? 0) > 0
}

function joinRuntimeSessionParts(parts: string[], t: Translate = translate): string {
  if (parts.length <= 1) {
    return parts[0] ?? ''
  }
  return t(
    'auto.components.settings.ProjectWindowsRuntimeSetting.runtimeSessionJoin',
    '{{value0}} and {{value1}}',
    { value0: parts.slice(0, -1).join(', '), value1: parts.at(-1) }
  )
}

function getLiveTerminalCountLabel(count: number, t: Translate = translate): string {
  return t(
    count === 1
      ? 'auto.components.settings.ProjectWindowsRuntimeSetting.liveTerminalSingular'
      : 'auto.components.settings.ProjectWindowsRuntimeSetting.liveTerminalPlural',
    count === 1 ? '{{count}} live terminal' : '{{count}} live terminals',
    { count }
  )
}

function getActiveTaskCountLabel(count: number, t: Translate = translate): string {
  return t(
    count === 1
      ? 'auto.components.settings.ProjectWindowsRuntimeSetting.activeTaskSingular'
      : 'auto.components.settings.ProjectWindowsRuntimeSetting.activeTaskPlural',
    count === 1 ? '{{count}} active task' : '{{count}} active tasks',
    { count }
  )
}

export function getRuntimeSessionWarning(
  summary?: ProjectRuntimeSessionSummary,
  t: Translate = translate
): string | null {
  const liveTerminalCount = summary?.liveTerminalCount ?? 0
  const activeTaskCount = summary?.activeTaskCount ?? 0
  if (liveTerminalCount === 0 && activeTaskCount === 0) {
    return null
  }

  const parts = [
    liveTerminalCount > 0 ? getLiveTerminalCountLabel(liveTerminalCount, t) : '',
    activeTaskCount > 0 ? getActiveTaskCountLabel(activeTaskCount, t) : ''
  ].filter((part) => part.length > 0)

  return t(
    'auto.components.settings.ProjectWindowsRuntimeSetting.runtimeSessionWarning',
    '{{value0}} will keep running in the current runtime. Let tasks finish or restart terminals before continuing.',
    { value0: joinRuntimeSessionParts(parts, t) }
  )
}
