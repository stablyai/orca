export type UsageEntry = {
  timestamp: string
  account: string
  model: string | null
  cwd: string | null
  gitBranch: string | null
  input: number
  output: number
  /** Cache reads plus cache writes. */
  cached: number
  /** Null when the model has no known price. */
  costUsd: number | null
}

/** Totals the factory engine wrote on a ticket; they carry no input/output split. */
export type ReportedTicket = { id: string; tokens: number | null; costUsd: number | null }

export type RollupRow = {
  key: string
  input: number
  output: number
  cached: number
  total: number
  costUsd: number
  /** Tokens left out of costUsd for lack of a price. */
  unpriced: number
}

export type UsageRollup = { byAccount: RollupRow[]; byTicket: RollupRow[]; byDay: RollupRow[] }

export const NO_TICKET = '(no ticket)'

/** Calendar day in the machine's time zone, so "today" matches the clock on screen. */
export function localDay(timestamp: string | number | Date): string {
  const date = new Date(timestamp)
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** Finds the ticket a session worked on from its folder or branch name. */
export function ticketMatcher(ids: string[]): (entry: UsageEntry) => string | null {
  const patterns = [...ids]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((id) => {
      const escaped = id.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // Boundaries keep ET-12 from claiming ET-123.
      return { id, pattern: new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i') }
    })
  return (entry) => {
    const where = `${entry.gitBranch ?? ''}\n${entry.cwd ?? ''}`
    return patterns.find(({ pattern }) => pattern.test(where))?.id ?? null
  }
}

function emptyRow(key: string): RollupRow {
  return { key, input: 0, output: 0, cached: 0, total: 0, costUsd: 0, unpriced: 0 }
}

function add(rows: Map<string, RollupRow>, key: string, entry: UsageEntry): void {
  const row = rows.get(key) ?? emptyRow(key)
  const total = entry.input + entry.output + entry.cached
  row.input += entry.input
  row.output += entry.output
  row.cached += entry.cached
  row.total += total
  row.costUsd += entry.costUsd ?? 0
  row.unpriced += entry.costUsd === null ? total : 0
  rows.set(key, row)
}

export function rollUp(entries: UsageEntry[], tickets: ReportedTicket[]): UsageRollup {
  const match = ticketMatcher(tickets.map((ticket) => ticket.id))
  const accounts = new Map<string, RollupRow>()
  const ticketRows = new Map<string, RollupRow>()
  const days = new Map<string, RollupRow>()
  for (const entry of entries) {
    add(accounts, entry.account, entry)
    add(ticketRows, match(entry) ?? NO_TICKET, entry)
    add(days, localDay(entry.timestamp), entry)
  }
  // Reported totals only fill tickets no transcript covers, so nothing counts twice.
  for (const ticket of tickets) {
    if (!ticketRows.has(ticket.id) && (ticket.tokens || ticket.costUsd)) {
      ticketRows.set(ticket.id, {
        ...emptyRow(ticket.id),
        total: ticket.tokens ?? 0,
        costUsd: ticket.costUsd ?? 0
      })
    }
  }
  const costliest = (rows: Map<string, RollupRow>): RollupRow[] =>
    [...rows.values()].sort((a, b) => b.costUsd - a.costUsd || b.total - a.total)
  return {
    byAccount: costliest(accounts),
    byTicket: costliest(ticketRows),
    byDay: [...days.values()].sort((a, b) => b.key.localeCompare(a.key))
  }
}

function csvCell(value: string): string {
  // A leading formula character would execute when the file opens in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function usageCsv(rollup: UsageRollup, usdToEur: number): string {
  const header = 'group,key,input_tokens,output_tokens,cached_tokens,total_tokens,usd,eur'
  const lines = (
    [
      ['account', rollup.byAccount],
      ['ticket', rollup.byTicket],
      ['day', rollup.byDay]
    ] as const
  ).flatMap(([group, rows]) =>
    rows.map((row) =>
      [
        group,
        csvCell(row.key),
        row.input,
        row.output,
        row.cached,
        row.total,
        row.costUsd.toFixed(4),
        (row.costUsd * usdToEur).toFixed(4)
      ].join(',')
    )
  )
  return `${[header, ...lines].join('\r\n')}\r\n`
}
