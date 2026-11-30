import type { IncomingHttpHeaders } from 'node:http'
import { mergeAgentHookRequestHeaders } from '../../../shared/agent-hook-listener/hook-envelope'
import { parseAgentHookJson } from '../../../shared/agent-hook-listener/request-body'
import {
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits,
  type ClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import {
  readClaudeStatusLineModel,
  type ClaudeStatusLineModel
} from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'

/** Merges transport headers and pre-parses JSON string payloads off the main thread. */
export function normalizeRawHookBody(body: unknown, headers: IncomingHttpHeaders): unknown {
  const merged = mergeAgentHookRequestHeaders(body, headers)
  if (typeof merged !== 'object' || merged === null || Array.isArray(merged)) {
    return merged
  }
  const record = merged as Record<string, unknown>
  if (typeof record.payload !== 'string') {
    return merged
  }
  const trimmed = record.payload.trim()
  if (!trimmed) {
    return merged
  }
  try {
    return { ...record, payload: parseAgentHookJson(record.payload) }
  } catch {
    return merged
  }
}

export function readSingleHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

export function parseClaudeStatusLinePayload(body: unknown): {
  rateLimits: ClaudeStatusLineRateLimits | null
  modelReport: ClaudeStatusLineModel | null
} | null {
  const form = readClaudeStatusLineForm(body)
  if (!form) {
    return null
  }
  const rateLimits = readClaudeStatusLineRateLimits(form)
  const modelReport = readClaudeStatusLineModel(form)
  if (!rateLimits && !modelReport) {
    return null
  }
  return { rateLimits, modelReport }
}
