import { renderCommandArgv, requestShowArgv, workerShowArgv } from './release-stuck-commands'
import { count, wrapText } from './release-stuck-preview-text'
import {
  countOutcome,
  notAttemptedCount,
  plannedCount,
  type ReleaseStuckReport,
  type RowResult,
  type StopReason
} from './release-stuck-report'
import type { ReleaseStuckTarget } from './release-stuck-target'

const MAX_IDS = 20

const KEPT_WORDS: Record<string, string> = {
  ownership_transferred: 'handed to another worker',
  user_kept: 'kept open',
  user_requested: 'kept open',
  no_owned_resource: 'no terminal of its own',
  external_terminal: "not Orca's terminal",
  user_takeover: 'taken over by you',
  legacy_ambiguous: 'recorded by an older Orca',
  federation_unsupported: 'on another Orca'
}

const SKIP_WORDS: Record<string, string> = {
  changed: 'changed since the list',
  running_now: 'running now',
  still_working: 'still working'
}

function tally(
  rows: RowResult[],
  key: (row: RowResult) => string,
  format = (label: string, n: number) => `${label} (${count(n)})`
): string {
  const counts = new Map<string, number>()
  for (const row of rows) {
    counts.set(key(row), (counts.get(key(row)) ?? 0) + 1)
  }
  return [...counts].map(([label, n]) => format(label, n)).join(', ')
}

/** A copyable command never wraps; it gets its own indented line. */
function commandLine(argv: string[]): string {
  return `    ${renderCommandArgv(argv)}`
}

function ids(rows: RowResult[]): string {
  const shown = rows.slice(0, MAX_IDS).map((row) => row.dispatchId)
  const more = rows.length > MAX_IDS ? `, and ${count(rows.length - MAX_IDS)} more; use --json` : ''
  return `${shown.join(', ')}${more}`
}

export function renderSummary(report: ReleaseStuckReport, target: ReleaseStuckTarget): string {
  const rows = (outcome: RowResult['outcome']) =>
    report.results.filter((row) => row.outcome === outcome)
  const released = rows('released')
  const closed = released.filter((row) => row.processAction === 'closed_agent_terminal').length
  const lines = wrapText(
    `Released ${count(released.length)} of ${count(plannedCount(report))}${
      closed > 0 ? ` (${count(closed)} had a still-open agent terminal, which was closed)` : ''
    }.`
  )
  const alreadyReleased = countOutcome(report, 'already_released')
  if (alreadyReleased > 0) {
    lines.push(`Already released ${count(alreadyReleased)}.`)
  }
  const stuck = rows('still_stuck')
  if (stuck.length > 0) {
    lines.push(
      ...wrapText(
        `Still stuck ${count(stuck.length)}: ${tally(stuck, (row) =>
          row.reason === 'identity_unproven'
            ? "couldn't confirm it's the same worker"
            : "exit couldn't be proven"
        )}.`
      ),
      ...wrapText("Re-running won't help until the process can be checked. Inspect one:", '  '),
      commandLine(workerShowArgv(target, stuck[0].dispatchId))
    )
  }
  const pending = rows('pending')
  if (pending.length > 0) {
    lines.push(`Pending ${count(pending.length)}: Orca will retry these on its own.`)
  }
  const kept = rows('kept')
  if (kept.length > 0) {
    lines.push(
      ...wrapText(
        `Kept ${count(kept.length)}: ${tally(kept, (row) => KEPT_WORDS[row.reason ?? ''] ?? row.reason ?? 'kept')}.`
      )
    )
  }
  const skipped = rows('skipped')
  if (skipped.length > 0) {
    lines.push(
      ...wrapText(
        `Skipped ${count(skipped.length)}: ${tally(skipped, (row) => SKIP_WORDS[row.reason ?? ''] ?? 'skipped')}.`
      )
    )
  }
  const failed = rows('failed')
  if (failed.length > 0) {
    lines.push(
      ...wrapText(
        `Failed ${count(failed.length)}: ${tally(
          failed,
          (row) => row.errorCode ?? 'error',
          (code, n) => `${code} x${count(n)}`
        )} (${ids(failed)}).`
      )
    )
  }
  for (const row of rows('unresolved')) {
    lines.push(
      `Unresolved 1: ${row.dispatchId}. Check:`,
      commandLine(requestShowArgv(target, row.requestId ?? ''))
    )
  }
  const notAttempted = notAttemptedCount(report)
  if (notAttempted > 0) {
    lines.push(`Not attempted ${count(notAttempted)} (left for later)`)
  }
  lines.push(`Took ${Math.round(report.elapsedMs / 1000)}s.`)
  return lines.join('\n')
}

// The unresolved stop's own message already says to check before running again.
const FOOTER_STOPS: ReadonlySet<StopReason> = new Set(['limit', 'interrupted'])

export function renderStop(report: ReleaseStuckReport, target: ReleaseStuckTarget): string[] {
  const stop = report.stoppedBy
  if (!stop) {
    return []
  }
  const last = report.results.at(-1)
  const footer =
    FOOTER_STOPS.has(stop) && (stop !== 'limit' || notAttemptedCount(report) > 0)
      ? [
          report.results.some((row) => row.outcome === 'unresolved')
            ? 'Check the unresolved release above before running the same command again.'
            : 'Run the same command again to continue.'
        ]
      : []
  return ['', ...stopMessage(stop, last, target), ...footer]
}

function stopMessage(
  stop: StopReason,
  last: RowResult | undefined,
  target: ReleaseStuckTarget
): string[] {
  const dispatchId = last?.dispatchId ?? 'the last worker'
  switch (stop) {
    case 'release_unresolved':
      return [
        ...wrapText(
          `Orca didn't answer in time while releasing ${dispatchId}. It may still finish. Check:`,
          '',
          ''
        ),
        commandLine(requestShowArgv(target, last?.requestId ?? '')),
        'before running the same command again.'
      ]
    case 'runtime_incompatible':
      return wrapText(
        "This Orca doesn't support this command. Update Orca, then run the same command again.",
        '',
        ''
      )
    case 'runtime_unavailable':
      return wrapText(
        "Couldn't reach Orca. Check that it's running, then run the same command again.",
        '',
        ''
      )
    case 'forbidden':
      return wrapText(
        `This Orca can change only the Run it coordinates here. Nothing was changed for ${dispatchId}.`,
        '',
        ''
      )
    case 'terminal_service_unresponsive':
      return wrapText(
        "Orca's terminal service isn't responding. Restart Orca, then run the same command again.",
        '',
        ''
      )
    case 'limit':
    case 'interrupted':
    case 'listing_incomplete':
    case 'remote_requires_run':
    case 'target_placeholder':
    case 'target_mismatch':
    case 'invalid_argument':
      return []
  }
}
