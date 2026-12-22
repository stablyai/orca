import type { Translate } from '@/i18n/use-translate'
import {
  workerDockBackgroundCommandCount,
  workerDockCommandCount,
  workerDockIsAgentKind,
  workerDockIsSubagentKind,
  workerDockJoinCounts,
  workerDockSubagentCount,
  workerDockWorkerCount,
  workerDockWorkflowCount
} from './worker-dock-labels'
import type { WorkerDockRowView } from './WorkerDockRow'

/** The tray's count in words. `chip` is the short form ("2 subagents · 1 command", "1 background
 *  command"); `spoken` always names commands in full ("2 subagents, 1 background command"). */
export function workerDockCountText(
  t: Translate,
  workers: number,
  subagents: number,
  /** Every background row, workflows included. */
  background: number,
  workflows = 0
): { chip: string; spoken: string } {
  const commands = background - workflows
  if (!workers && !subagents && !background) {
    return { chip: '', spoken: '' }
  }
  const chipParts: string[] = []
  const spokenParts: string[] = []
  if (workers) {
    const text = workerDockWorkerCount(t, workers)
    chipParts.push(text)
    spokenParts.push(text)
  }
  if (subagents) {
    const text = workerDockSubagentCount(t, subagents)
    chipParts.push(text)
    spokenParts.push(text)
  }
  if (workflows) {
    const text = workerDockWorkflowCount(t, workflows)
    chipParts.push(text)
    spokenParts.push(text)
  }
  if (commands) {
    const named = workerDockBackgroundCommandCount(t, commands)
    spokenParts.push(named)
    chipParts.push(workers || subagents || workflows ? workerDockCommandCount(t, commands) : named)
  }
  return {
    chip: workerDockJoinCounts(t, chipParts, false),
    spoken: workerDockJoinCounts(t, spokenParts, true)
  }
}

export function workerDockSummary(
  identities: readonly { id: string; state: WorkerDockRowView['state']; kind?: string }[],
  rows: ReadonlyMap<string, WorkerDockRowView>,
  t: Translate
) {
  let failures = 0
  let needsYou = 0
  let running = 0
  let workers = 0
  let subagents = 0
  let workflows = 0
  const kinds = new Set<string>()
  for (const row of identities) {
    const kind = row.kind ?? rows.get(row.id)?.kind ?? 'worker'
    kinds.add(kind)
    if (kind === 'workflow') {
      workflows++
    }
    // Orchestration workers, provider subagents, and background commands are counted apart.
    if (workerDockIsSubagentKind(kind)) {
      subagents++
    } else if (workerDockIsAgentKind(kind)) {
      workers++
    }
    if (row.state === 'failed' || row.state === 'unexpected') {
      failures++
    } else if (row.state === 'needs-you') {
      needsYou++
    } else if (row.state === 'running' || row.state === 'starting' || row.state === 'stopping') {
      running++
    }
  }
  // Every listed row, for the all-failed check and whether anything is shown at all.
  const total = identities.length
  const commands = total - workers - subagents
  const { chip, spoken } = workerDockCountText(t, workers, subagents, commands, workflows)
  const status = failures
    ? t('components.native-chat.workerDock.failedCount', '{{count}} failed', { count: failures })
    : needsYou
      ? t('components.native-chat.workerDock.needsYouCount', '{{count}} needs you', {
          count: needsYou
        })
      : running
        ? t('components.native-chat.workerDock.runningCount', '{{count}} running', {
            count: running
          })
        : ''
  return {
    failures,
    needsYou,
    running,
    mixed: kinds.size > 1,
    total,
    workers,
    subagents,
    commands,
    workflows,
    label: chip,
    spoken,
    count: [spoken, status].filter(Boolean).join(' · ')
  }
}

/** The chip's text, never empty, and never a worker's own title (its row names it): what needs the
 *  user ("1 needs you · 4 workers", or "2 needs you" when all do), what runs within one agent kind
 *  ("3 running"), or the count ("2 subagents · 1 command", "1 worker · 2 subagents", "1 background
 *  command"), or the empty copy with no rows. A held roster can outlive its live count by a
 *  gesture, so it then counts its own rows. */
export function workerDockChipLabel(
  t: Translate,
  {
    summary,
    rows,
    empty
  }: {
    summary: {
      total: number
      failures: number
      needsYou: number
      running: number
      workers: number
      subagents: number
      commands: number
      workflows: number
      label: string
    }
    rows: { workers: number; subagents: number; commands: number; workflows: number }
    empty: string | null
  }
): string {
  if (empty !== null) {
    return empty
  }
  if (!summary.total) {
    return workerDockCountText(t, rows.workers, rows.subagents, rows.commands, rows.workflows).chip
  }
  if (summary.failures === summary.total) {
    return t('components.native-chat.workerDock.failedCount', '{{count}} failed', {
      count: summary.failures
    })
  }
  const singleAgentCategory = !(summary.workers > 0 && summary.subagents > 0)
  const attention = summary.failures + summary.needsYou
  if (attention) {
    const needsYou = t('components.native-chat.workerDock.needsYouCount', '{{count}} needs you', {
      count: attention
    })
    // Every listed item needs you and only one agent category is present: no extra count needed.
    return attention === summary.total && !summary.commands && singleAgentCategory
      ? needsYou
      : [needsYou, summary.label].join(' · ')
  }
  // With background commands or both workers and subagents listed, the count names them apart.
  return summary.running && !summary.commands && singleAgentCategory
    ? t('components.native-chat.workerDock.runningCount', '{{count}} running', {
        count: summary.running
      })
    : summary.label
}

/** The counts that name the card (header, region, chip glyph, spoken chip, pill total). A held
 *  roster can outlive its live count by a gesture; they then read the rows it still shows, while
 *  live failure and status words stay as reported. */
export function workerDockNamedCounts(
  t: Translate,
  summary: ReturnType<typeof workerDockSummary>,
  held: { workers: number; subagents: number; commands: number; workflows: number }
): ReturnType<typeof workerDockSummary> {
  if (summary.total) {
    return summary
  }
  const text = workerDockCountText(t, held.workers, held.subagents, held.commands, held.workflows)
  return {
    ...summary,
    ...held,
    total: held.workers + held.subagents + held.commands,
    label: text.chip,
    spoken: text.spoken
  }
}

/** The chip's text, its spoken form (the counts at its end name both groups in full: "2 workers, 1
 *  background command"), and the counts that name the card. */
export function workerDockChip(
  t: Translate,
  input: Omit<Parameters<typeof workerDockChipLabel>[1], 'summary'> & {
    summary: ReturnType<typeof workerDockSummary>
  }
): { label: string; spoken: string; named: ReturnType<typeof workerDockSummary> } {
  const label = workerDockChipLabel(t, input)
  const named = workerDockNamedCounts(t, input.summary, input.rows)
  const spoken =
    named.spoken && label.endsWith(named.label)
      ? label.slice(0, label.length - named.label.length) + named.spoken
      : label
  return { label, spoken, named }
}

/** What the chip's running mark stands for when only one sort of background work is listed. */
export function workerDockChipMark(named: {
  workers: number
  subagents: number
  commands: number
  workflows: number
}): 'terminal' | 'workflow' | undefined {
  if (named.workers || named.subagents || !named.commands) {
    return undefined
  }
  if (!named.workflows) {
    return 'terminal'
  }
  return named.workflows === named.commands ? 'workflow' : undefined
}
