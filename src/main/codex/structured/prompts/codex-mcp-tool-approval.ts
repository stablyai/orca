import {
  readRecord,
  readString as readRecordString
} from '../../app-server/codex-item-field-readers'

/** Same test as Codex's own TUI: an MCP tool-call approval with no form fields to fill. */
export function isCodexMcpToolApproval(params: unknown): boolean {
  const record = readRecord(params)
  if (readRecordString(readRecord(record._meta), 'codex_approval_kind') !== 'mcp_tool_call') {
    return false
  }
  if (record.mode !== undefined && record.mode !== 'form') {
    return false
  }
  const schema = record.requestedSchema
  if (schema === undefined || schema === null) {
    return true
  }
  const properties = readRecord(schema).properties
  return (
    readRecord(schema).type === 'object' &&
    typeof properties === 'object' &&
    properties !== null &&
    !Array.isArray(properties) &&
    Object.keys(properties).length === 0
  )
}

export type CodexMcpToolApprovalDecision = 'accept' | 'acceptForSession' | 'acceptAlways' | 'cancel'

/** Codex's TUI offers Allow and Cancel, plus Allow for this session and Always allow only when the
 *  request allows each. */
export function codexMcpToolApprovalDecisions(params: unknown): CodexMcpToolApprovalDecision[] {
  const persist = readRecord(readRecord(params)._meta).persist
  const persists = (mode: 'session' | 'always') =>
    Array.isArray(persist) ? persist.includes(mode) : persist === mode
  return [
    'accept',
    ...(persists('session') ? (['acceptForSession'] as const) : []),
    ...(persists('always') ? (['acceptAlways'] as const) : []),
    'cancel'
  ]
}
