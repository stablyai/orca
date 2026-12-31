import { splitByteOrderMark } from '#shared/text/byte-order-mark'
import { parseTomlKeyPath } from './config-toml-key-path'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  joinPreservingTrailingNewline,
  updateTomlLineScanState
} from './config-toml-line-scan'

// Managed account homes store credentials in auth.json; system keyring/workspace pins must not shadow or log them out.
export const CODEX_MANAGED_AUTH_STORE_MARKER = '# orca: managed account home owns auth.json'
const MANAGED_AUTH_STORE_LINE = `cli_auth_credentials_store = "file" ${CODEX_MANAGED_AUTH_STORE_MARKER}`
const MANAGED_HOME_STRIPPED_AUTH_KEYS = new Set([
  'cli_auth_credentials_store',
  'forced_chatgpt_workspace_id',
  'forced_login_method'
])

/** Remove Orca's line so it never reaches the user's own ~/.codex config. */
export function stripCodexManagedAuthStore(config: string): string {
  if (!config.includes(CODEX_MANAGED_AUTH_STORE_MARKER)) {
    return config
  }
  const { bom, text } = splitByteOrderMark(config)
  const usesCrlf = text.includes('\r\n')
  let scan = createTomlLineScanState()
  const kept: string[] = []
  for (const line of text.split('\n')) {
    const structural = isTomlStructuralLine(scan)
    scan = updateTomlLineScanState(scan, line)
    if (structural && isManagedAuthStoreLine(line)) {
      continue
    }
    kept.push(line)
  }
  if (kept.every((line) => line.trim() === '')) {
    return ''
  }
  return `${bom}${joinPreservingTrailingNewline(kept, usesCrlf)}`
}

/**
 * Ensures a managed Codex home reads and writes its own auth.json without being shadowed by
 * OS keyrings or logged out by ~/.codex workspace/login-method restrictions.
 */
export function applyCodexManagedAuthStore(config: string): string {
  const { bom, text } = splitByteOrderMark(stripTopLevelManagedAuthConflicts(config))
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  if (text.length === 0) {
    return `${bom}${MANAGED_AUTH_STORE_LINE}${newline}`
  }
  // Top-level keys must precede every table, while keeping any UTF-8 BOM at byte 0.
  return `${bom}${MANAGED_AUTH_STORE_LINE}${newline}${text}`
}

function stripTopLevelManagedAuthConflicts(config: string): string {
  const { bom, text } = splitByteOrderMark(config)
  if (text.length === 0) {
    return ''
  }
  const usesCrlf = text.includes('\r\n')
  let scan = createTomlLineScanState()
  let inPreamble = true
  let skippingMultiline = false
  const kept: string[] = []
  for (const line of text.split('\n')) {
    const structural = isTomlStructuralLine(scan)
    const nextScan = updateTomlLineScanState(scan, line)
    if (skippingMultiline) {
      scan = nextScan
      if (isTomlStructuralLine(nextScan)) {
        skippingMultiline = false
      }
      continue
    }
    if (structural && inPreamble) {
      if (getTomlTableHeader(line)) {
        inPreamble = false
      } else if (isManagedAuthStoreLine(line) || isStrippedManagedAuthKeyLine(line)) {
        scan = nextScan
        skippingMultiline = !isTomlStructuralLine(nextScan)
        continue
      }
    }
    scan = nextScan
    kept.push(line)
  }
  if (kept.every((line) => line.trim() === '')) {
    return ''
  }
  return `${bom}${joinPreservingTrailingNewline(kept, usesCrlf)}`
}

function isManagedAuthStoreLine(line: string): boolean {
  return line.trim() === MANAGED_AUTH_STORE_LINE
}

function isStrippedManagedAuthKeyLine(line: string): boolean {
  const parsed = parseTomlKeyPath(line)
  return (
    parsed !== null &&
    parsed.segments.length === 1 &&
    line[parsed.end] === '=' &&
    MANAGED_HOME_STRIPPED_AUTH_KEYS.has(parsed.segments[0]!)
  )
}
