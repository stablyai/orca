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
  const lines = config.split('\n')
  const kept: string[] = []
  let scanState = createTomlLineScanState()
  let table: readonly string[] = []
  let skippingTable = false
  let skippingValue = false

  for (const line of lines) {
    if (!isTomlStructuralLine(scanState)) {
      if (!skippingTable && !skippingValue) {
        kept.push(line)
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
        kept.push(line)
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

    kept.push(line)
    scanState = updateTomlLineScanState(scanState, line)
  }

  return kept.join('\n')
}

function isOmittedDesktopTable(segments: readonly string[]): boolean {
  return (
    startsWithPath(segments, DESKTOP_APPROVAL_TABLE) || startsWithPath(segments, DESKTOP_NOTIFY_KEY)
  )
}

function isOmittedDesktopKey(table: readonly string[], key: readonly string[]): boolean {
  const full = [...table, ...key]
  return samePath(full, DESKTOP_APPROVAL_TABLE) || samePath(full, DESKTOP_NOTIFY_KEY)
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

function samePath(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index])
}

function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index])
}
