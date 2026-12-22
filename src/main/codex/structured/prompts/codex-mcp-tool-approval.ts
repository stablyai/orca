import {
  readRecord,
  readString as readRecordString
} from '../../app-server/codex-item-field-readers'
import { ORCHESTRATION_BRIDGE_SERVER_NAME } from '../../../mcp-servers/orchestration-bridge/orchestration-bridge-name'
import { codexOrchestrationBridge } from '../../../mcp-servers/orchestration-bridge/orchestration-bridge-slot'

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

export type CodexMcpToolApprovalDecision = 'accept' | 'acceptForSession' | 'cancel'

/** Codex's TUI offers Allow and Cancel, plus Allow for this session only when the request allows it. */
export function codexMcpToolApprovalDecisions(params: unknown): CodexMcpToolApprovalDecision[] {
  // Every bot message is its own decision.
  if (
    codexOrchestrationBridge()?.isServing() &&
    readRecordString(readRecord(params), 'serverName') === ORCHESTRATION_BRIDGE_SERVER_NAME
  ) {
    return ['accept', 'cancel']
  }
  const persist = readRecord(readRecord(params)._meta).persist
  const persistsSession = Array.isArray(persist)
    ? persist.includes('session')
    : persist === 'session'
  return persistsSession ? ['accept', 'acceptForSession', 'cancel'] : ['accept', 'cancel']
}
