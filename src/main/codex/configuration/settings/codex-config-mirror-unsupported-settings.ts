import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../toml/config-toml-line-scan'
import { parseTomlKeyPath, parseTomlTableHeaderPath } from '../toml/config-toml-key-path'

// Codex Desktop writes these; the CLI Orca launches rejects them and warns on every turn.
const DESKTOP_APPROVAL_TABLE = ['computer_use', 'windows', 'always_allowed_app_ids']
const DESKTOP_NOTIFY_KEY = ['sandbox_workspace_write', 'notify']

export function omitUnsupportedDesktopCodexSettings(config: string): string {
  const endsWithNewline = config.endsWith('\n')
  const lines = config.split('\n')
  if (endsWithNewline) {
    lines.pop()
  }
  const kept: string[] = []
  let lastKeptIndex = -1
  let scanState = createTomlLineScanState()
  let table: readonly string[] = []
  let skippingTable = false
  let skippingValue = false

  const keep = (index: number, line: string) => {
    kept.push(line)
    lastKeptIndex = index
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!isTomlStructuralLine(scanState)) {
      if (!skippingTable && !skippingValue) {
        keep(index, line)
      }
      scanState = updateTomlLineScanState(scanState, line)
      if (isTomlStructuralLine(scanState)) {
        skippingValue = false
      }
      continue
    }

    const header = getTomlTableHeader(line)
    if (header) {
      const parsed = parseTomlTableHeaderPath(header)
      table = parsed?.segments ?? []
      skippingTable = parsed !== null && isOmittedDesktopTable(table)
      skippingValue = false
      if (!skippingTable) {
        keep(index, line)
      }
      scanState = updateTomlLineScanState(scanState, line)
      continue
    }

    if (skippingTable) {
      scanState = updateTomlLineScanState(scanState, line)
      continue
    }

    const key = assignmentKeySegments(line)
    if (key && isOmittedDesktopKey(table, key)) {
      scanState = updateTomlLineScanState(scanState, line)
      skippingValue = !isTomlStructuralLine(scanState)
      continue
    }

    keep(index, line)
    scanState = updateTomlLineScanState(scanState, line)
  }

  if (lastKeptIndex === -1) {
    return ''
  }
  const body = kept.join('\n')
  // The LF after a kept line belongs to that line, even when the next section is dropped.
  return endsWithNewline || lastKeptIndex < lines.length - 1 ? `${body}\n` : body
}

function isOmittedDesktopTable(segments: readonly string[]): boolean {
  return (
    startsWithPath(segments, DESKTOP_APPROVAL_TABLE) || startsWithPath(segments, DESKTOP_NOTIFY_KEY)
  )
}

function isOmittedDesktopKey(table: readonly string[], key: readonly string[]): boolean {
  const full = [...table, ...key]
  return startsWithPath(full, DESKTOP_APPROVAL_TABLE) || startsWithPath(full, DESKTOP_NOTIFY_KEY)
}

function assignmentKeySegments(line: string): string[] | null {
  const parsed = parseTomlKeyPath(line)
  if (!parsed) {
    return null
  }
  let index = parsed.end
  while (line[index] === ' ' || line[index] === '\t') {
    index += 1
  }
  return line[index] === '=' ? parsed.segments : null
}

function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index])
}
