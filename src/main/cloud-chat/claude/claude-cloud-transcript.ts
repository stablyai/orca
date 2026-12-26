export type ClaudeCloudRow =
  | { kind: 'person' | 'claude'; text: string; cut: boolean }
  | { kind: 'call'; tool: string; text: string }
  | { kind: 'ended' | 'stopped' | 'other' }

export type ClaudeCloudPage = {
  rows: ClaudeCloudRow[]
  /** More events lie past this page, in the direction it was read. */
  more: boolean
  /** Null when there was nothing to read. */
  ids: { first: string; last: string } | null
}

const PREAMBLE = 'The transcript below is verbatim content from another session'
const HEADER = /^\[(.+) \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC(, start only)?\]$/
const FOOTER = /^\[(no )?more pages · first ([\w-]+) · last ([\w-]+)\]$/
const STOPPED = '[the turn was stopped or failed]'
const NO_MESSAGES = '[no messages on this page]'
const CALL = /^Claude calls (\S.*)$/

type OpenRow = { label: string; cut: boolean; body: string[] }

function closeRow({ label, cut, body }: OpenRow): ClaudeCloudRow {
  const text = body.join('\n').trim()
  if (label === STOPPED) {
    return { kind: 'stopped' }
  }
  if (label === 'turn ended') {
    return { kind: text === STOPPED ? 'stopped' : 'ended' }
  }
  const tool = CALL.exec(label)?.[1]
  if (tool) {
    return { kind: 'call', tool, text }
  }
  if (label === 'Claude') {
    return { kind: 'claude', text, cut }
  }
  return label.endsWith('message to Claude') ? { kind: 'person', text, cut } : { kind: 'other' }
}

/**
 * Reads one page of a session. The tool indents all a session says by two spaces, so text in it can't
 * pose as a row of its own. Null for a page with anything else in the first column: guessing there
 * could show a running turn as finished.
 */
export function readClaudeCloudPage(text: string): ClaudeCloudPage | null {
  const lines = text.trimEnd().split('\n')
  if (!lines.shift()?.startsWith(PREAMBLE)) {
    return null
  }
  const bottom = lines.pop() ?? ''
  if (bottom === NO_MESSAGES && lines.length === 0) {
    return { rows: [], more: false, ids: null }
  }
  const [, end, first, last] = FOOTER.exec(bottom) ?? []
  if (!first || !last) {
    return null
  }
  const open: OpenRow[] = []
  for (const line of lines) {
    if (line === '' || line.startsWith('  ')) {
      open.at(-1)?.body.push(line.slice(2))
      continue
    }
    if (line === NO_MESSAGES) {
      continue
    }
    const [, label, cut] = line === STOPPED ? [line, line] : (HEADER.exec(line) ?? [])
    if (!label || (label.startsWith('turn ') && label !== 'turn ended')) {
      return null
    }
    open.push({ label, cut: cut !== undefined, body: [] })
  }
  return { rows: open.map(closeRow), more: !end, ids: { first, last } }
}
