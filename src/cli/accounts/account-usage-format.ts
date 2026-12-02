import { getProviderDisplayName } from '../../shared/agent-usage/display/usage-provider-windows'
import {
  ACCOUNT_USAGE_AGENTS,
  type AccountUsageRow,
  type AccountUsageWindow
} from './account-usage-rows'

const ACTIVE_SUFFIX = ' (active)'

/** Time until a reset, e.g. `2d 2h`, `2h 0m`, or `45m`; a reset already passed reads `0m`. */
function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  if (days > 0) {
    return `${days}d ${hours}h`
  }
  if (hours > 0) {
    return `${hours}h ${minutes % 60}m`
  }
  return `${minutes}m`
}

function formatWindow(window: AccountUsageWindow, now: number): string {
  const percent = `${window.name} ${Math.round(window.usedPercent)}%`
  return window.resetsAt === null
    ? percent
    : `${percent} (resets in ${formatDuration(Date.parse(window.resetsAt) - now)})`
}

function rowLabel(row: AccountUsageRow): string {
  return `${row.label ?? ''}${row.active && row.label !== null ? ACTIVE_SUFFIX : ''}`
}

/** One indented line: the padded label, then the windows or the reason usage is unavailable. */
function formatRow(row: AccountUsageRow, labelWidth: number, now: number): string {
  const usage =
    row.status === 'ok'
      ? row.windows.map((window) => formatWindow(window, now)).join('  ')
      : row.error
  const stale = row.status === 'ok' && row.error ? `  [stale: ${row.error}]` : ''
  return `  ${rowLabel(row).padEnd(labelWidth)}${labelWidth > 0 ? '  ' : ''}${usage}${stale}`
}

/** Renders usage rows grouped by agent; agents with neither usage nor managed accounts collapse into one footer. */
export function formatAccountUsage(rows: readonly AccountUsageRow[], now: number): string {
  const blocks: string[] = []
  const unavailable: string[] = []
  for (const agent of ACCOUNT_USAGE_AGENTS) {
    const agentRows = rows.filter((entry) => entry.agent === agent)
    if (agentRows.length === 0) {
      continue
    }
    const name = getProviderDisplayName(agent)
    if (agentRows.every((entry) => entry.status === 'unavailable' && entry.accountId === null)) {
      const reason = agentRows.find((entry) => entry.error)?.error
      unavailable.push(`  ${name}${reason ? `: ${reason}` : ''}`)
      continue
    }
    const labelWidth = Math.max(...agentRows.map((entry) => rowLabel(entry).length))
    blocks.push([name, ...agentRows.map((entry) => formatRow(entry, labelWidth, now))].join('\n'))
  }
  if (unavailable.length > 0) {
    blocks.push(['No usage', ...unavailable].join('\n'))
  }
  return blocks.length > 0 ? blocks.join('\n\n') : 'No agent usage reported.'
}
