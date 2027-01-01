import type {
  ConnectorTurnActivity,
  ConnectorTurnActivityStep
} from '#shared/connectors/connector-turn-activity-contract'
import { clipActivityText } from '#shared/connectors/connector-turn-activity-line'

const MAX_SHOWN_PLAN_STEPS = 8

export type PlanStepMark = '✓' | '▸' | '○'

/** Explicit plan steps, one line each, windowed from the first unfinished step; the running step always shows. */
export function formatPlanSteps(
  steps: readonly ConnectorTurnActivityStep[],
  formatLine: (mark: PlanStepMark, text: string) => string = (mark, text) => `${mark} ${text}`
): string {
  const clean = steps.filter((step) => step.title.trim().length > 0)
  if (clean.length === 0) {
    return ''
  }
  const current = clean.findIndex((step) => step.status !== 'completed')
  const from = Math.max(
    0,
    Math.min((current === -1 ? clean.length : current) - 1, clean.length - MAX_SHOWN_PLAN_STEPS)
  )
  const end = from + MAX_SHOWN_PLAN_STEPS
  const stepLine = (step: ConnectorTurnActivityStep): string =>
    formatLine(
      step.status === 'in_progress' ? '▸' : step.status === 'completed' ? '✓' : '○',
      clipActivityText(step.title)
    )
  const foldedLines = (hidden: readonly ConnectorTurnActivityStep[]): string[] =>
    hidden.length === 0
      ? []
      : [
          formatLine(
            hidden.every((step) => step.status === 'completed') ? '✓' : '○',
            `${hidden.length} more`
          )
        ]
  // Agents can work out of order, so the running step may sit past the window.
  const active = clean.findIndex((step) => step.status === 'in_progress')
  return [
    ...(from > 0 ? [formatLine('✓', `${from} earlier ${from === 1 ? 'step' : 'steps'}`)] : []),
    ...clean.slice(from, end).map(stepLine),
    ...(active >= end
      ? [
          ...foldedLines(clean.slice(end, active)),
          stepLine(clean[active]),
          ...foldedLines(clean.slice(active + 1))
        ]
      : foldedLines(clean.slice(end)))
  ].join('\n')
}

export const WORKING_TEXT = 'Working on it…'

/** Plain words: a step can hold markup characters. */
export function turnStatusText(activity: Pick<ConnectorTurnActivity, 'text' | 'steps'>): string {
  const line = activity.text || WORKING_TEXT
  const plan = formatPlanSteps(activity.steps ?? [])
  return plan ? `${line}\n\n${plan}` : line
}
