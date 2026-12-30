import type { Translate } from '@/i18n/use-translate'
import {
  workerDockBackgroundCommandCount,
  workerDockCommandCount,
  workerDockDoneCount,
  workerDockIsAgentKind,
  workerDockIsSubagentKind,
  workerDockJoinCounts,
  workerDockMixedCount,
  workerDockSubagentCount,
  workerDockWorkerCount,
  workerDockWorkflowAgentCount,
  workerDockWorkflowCount
} from './worker-dock-labels'
import type { WorkerDockRowView } from './WorkerDockRow'
import { workerDockGlyph } from './worker-dock-card-order'
import { workflowStateWord } from './worker-dock-workflow-words'

/** The tray's count in words. `chip` is the short form ("2 subagents · 1 command", "1 background
 *  command"); `spoken` always names commands in full ("2 subagents, 1 background command"). */
export function workerDockCountText(
  t: Translate,
  workers: number,
  subagents: number,
  /** Every background row, workflows included. */
  background: number,
  workflows = 0,
  /** Done of dispatched, across those workflows. */
  runAgents = { done: 0, total: 0 },
  /** Ended runs' failures: second, so a narrow chip that cuts its end still says them. */
  failed = ''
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
    if (runAgents.total > 0) {
      const agents = workerDockWorkflowAgentCount(t, runAgents.done, runAgents.total)
      chipParts.push(agents)
      spokenParts.push(agents)
    }
  }
  if (commands) {
    const named = workerDockBackgroundCommandCount(t, commands)
    spokenParts.push(named)
    chipParts.push(workers || subagents || workflows ? workerDockCommandCount(t, commands) : named)
  }
  if (failed) {
    // A leading workflow keeps its own agents beside it.
    const at = !workers && !subagents && workflows && runAgents.total > 0 ? 2 : 1
    chipParts.splice(at, 0, failed)
    spokenParts.splice(at, 0, failed)
  }
  return {
    chip: workerDockJoinCounts(t, chipParts, false),
    spoken: workerDockJoinCounts(t, spokenParts, true)
  }
}

export type SummaryIdentity = {
  id: string
  state: WorkerDockRowView['state']
  kind?: string
  ended?: boolean
  /** A workflow run's failures, which count whether it still runs or not. */
  runFailures?: number
  /** A workflow run's agents, done of dispatched. */
  runAgents?: { done: number; total: number }
  /** Finished work's agents that are done. */
  doneAgents?: number
}

/** What the chip's counts and marks stand for: the work still open, or the ended runs when only
 *  those are left. */
export function workerDockOpenIdentities<T extends { ended?: boolean }>(
  identities: readonly T[]
): readonly T[] {
  const open = identities.filter((row) => !row.ended)
  return open.length > 0 && open.length < identities.length ? open : identities
}

export function workerDockSummary(
  identities: readonly SummaryIdentity[],
  rows: ReadonlyMap<string, WorkerDockRowView>,
  t: Translate
) {
  let failures = 0
  let needsYou = 0
  let running = 0
  let workers = 0
  let subagents = 0
  let workflows = 0
  const runAgents = { done: 0, total: 0 }
  const kinds = new Set<string>()
  const counted = workerDockOpenIdentities(identities)
  const endedOnly = identities.length > 0 && identities.every((row) => row.ended)
  const runFailures = identities.reduce((sum, row) => sum + (row.runFailures ?? 0), 0)
  const done = identities.reduce((sum, row) => sum + (row.doneAgents ?? 0), 0)
  for (const row of identities) {
    kinds.add(row.kind ?? rows.get(row.id)?.kind ?? 'worker')
  }
  for (const row of counted) {
    const kind = row.kind ?? rows.get(row.id)?.kind ?? 'worker'
    if (kind === 'workflow') {
      workflows++
      runAgents.done += row.runAgents?.done ?? 0
      runAgents.total += row.runAgents?.total ?? 0
    }
    // Orchestration workers, provider subagents, and background commands are counted apart.
    if (workerDockIsSubagentKind(kind)) {
      subagents++
    } else if (workerDockIsAgentKind(kind)) {
      workers++
    }
    if (row.state === 'failed' && row.runFailures !== undefined) {
      // Counted in runFailures, and never something that needs the user.
    } else if (row.state === 'failed' || row.state === 'unexpected') {
      failures++
    } else if (row.state === 'needs-you') {
      needsYou++
    } else if (row.state === 'running' || row.state === 'starting' || row.state === 'stopping') {
      running++
    }
  }
  // Beside open work, run failures follow its label; alone, they are it.
  if (endedOnly) {
    failures += runFailures
  }
  const endedFailed = endedOnly ? 0 : runFailures
  // Every listed row, for the all-failed check and whether anything is shown at all.
  const total = counted.length
  const commands = total - workers - subagents
  const { chip, spoken } = workerDockCountText(
    t,
    workers,
    subagents,
    commands,
    workflows,
    runAgents
  )
  // Said aloud as it changes: each agent a run finishes is progress, not news.
  const quiet = runAgents.total
    ? workerDockCountText(t, workers, subagents, commands, workflows).spoken
    : spoken
  const allFailed = failures + endedFailed
  // Beside open failures these are already in the one count.
  const withFailed =
    endedFailed && !failures
      ? workerDockCountText(
          t,
          workers,
          subagents,
          commands,
          workflows,
          runAgents,
          t('components.native-chat.workerDock.failedCount', '{{count}} failed', {
            count: endedFailed
          })
        )
      : null
  const finished = endedOnly && done ? workerDockDoneCount(t, done) : ''
  const status = [
    needsYou
      ? t('components.native-chat.workerDock.needsYouCount', '{{count}} needs you', {
          count: needsYou
        })
      : running && !failures
        ? t('components.native-chat.workerDock.runningCount', '{{count}} running', {
            count: running
          })
        : '',
    allFailed
      ? t('components.native-chat.workerDock.failedCount', '{{count}} failed', { count: allFailed })
      : ''
  ]
  return {
    failures,
    needsYou,
    running,
    endedFailed,
    endedOnly,
    done,
    mixed: kinds.size > 1,
    total,
    workers,
    subagents,
    commands,
    workflows,
    label: chip,
    spoken,
    withFailed,
    count: [spoken, ...status].filter(Boolean).join(' · '),
    announced: [finished || quiet, ...status].filter(Boolean).join(' · ')
  }
}

/** The chip's text, never empty, and never a worker's own title (its row names it): what needs the
 *  user ("1 needs you · 4 workers", or "2 needs you" when all do), what failed, what runs within one agent kind
 *  ("3 running"), or the count ("2 subagents · 1 command", "1 worker · 2 subagents", "1 background
 *  command"), or, once nothing runs, how many agents are done ("5 done"), or the empty copy with no rows. A held roster can outlive its live count by a
 *  gesture, so it then counts its own rows. */
export function workerDockChipLabel(
  t: Translate,
  input: {
    summary: ReturnType<typeof workerDockSummary>
    rows: { workers: number; subagents: number; commands: number; workflows: number }
    empty: string | null
  }
): string {
  const label = openWorkChipLabel(t, input)
  const { endedFailed, failures, withFailed } = input.summary
  if (input.empty === null && withFailed && label === input.summary.label) {
    return withFailed.chip
  }
  return input.empty === null && endedFailed && !failures
    ? workerDockJoinCounts(
        t,
        [
          label,
          t('components.native-chat.workerDock.failedCount', '{{count}} failed', {
            count: endedFailed
          })
        ],
        false
      )
    : label
}

function openWorkChipLabel(
  t: Translate,
  { summary, rows, empty }: Parameters<typeof workerDockChipLabel>[1]
): string {
  if (empty !== null) {
    return empty
  }
  if (!summary.total) {
    return workerDockCountText(t, rows.workers, rows.subagents, rows.commands, rows.workflows).chip
  }
  // Ended runs ask nothing of the user, so alone they never read "needs you".
  const failed = summary.failures
    ? t('components.native-chat.workerDock.failedCount', '{{count}} failed', {
        count: summary.failures + summary.endedFailed
      })
    : ''
  const done = summary.done ? workerDockDoneCount(t, summary.done) : ''
  if (failed && (summary.endedOnly || summary.failures === summary.total)) {
    return done ? workerDockJoinCounts(t, [done, failed], false) : failed
  }
  if (done && summary.endedOnly) {
    return done
  }
  const singleAgentCategory = !(summary.workers > 0 && summary.subagents > 0)
  const attention = summary.failures + summary.needsYou
  if (attention) {
    const needsYou = summary.needsYou
      ? t('components.native-chat.workerDock.needsYouCount', '{{count}} needs you', {
          count: summary.needsYou
        })
      : ''
    // These counts already cover every listed item of one agent category: no extra count needed.
    const covered = attention === summary.total && !summary.commands && singleAgentCategory
    return [needsYou, failed, covered ? '' : summary.label].filter(Boolean).join(' · ')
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
  input: Parameters<typeof workerDockChipLabel>[1] & {
    top?: SummaryIdentity
    topRow?: WorkerDockRowView
    run?: WorkerDockRowView['workflow']
  }
) {
  const { summary, top, topRow, run } = input
  const named = workerDockNamedCounts(t, summary, input.rows)
  if (summary.endedOnly && run?.state === 'stopped') {
    const { done, total } = run
    const word = workflowStateWord(t, 'stopped')
    const agents = total ? workerDockWorkflowAgentCount(t, done, total) : ''
    const label = agents ? workerDockMixedCount(t, word, agents, false) : word
    const spoken = agents ? workerDockMixedCount(t, word, agents, true) : word
    return { label, spoken, named, glyph: false, announced: spoken } as const
  }
  const glyph = top
    ? topRow?.workflow?.state !== 'stopped' && workerDockGlyph({ ...top, retired: topRow?.retired })
    : undefined
  const label = workerDockChipLabel(t, input)
  // The counts sit at the end of the open work's label, before any ended runs' failures.
  const open = openWorkChipLabel(t, input)
  const spoken =
    summary.withFailed && label === summary.withFailed.chip
      ? summary.withFailed.spoken
      : named.spoken && open.endsWith(named.label)
        ? open.slice(0, open.length - named.label.length) + named.spoken + label.slice(open.length)
        : label
  return { label, spoken, named, glyph, announced: summary.announced } as const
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
