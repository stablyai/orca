// Security boundary: fail-closed canonicalization, response parser, and eligibility gate for
// delegating ACP permission review to an independent, tool-free Orca agent.
import * as z from 'zod'
import { agentChatPermissionModes } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  normalizeExternalPermissionReviewerSettings,
  type ExternalPermissionReviewerSettings
} from '#shared/settings/external-permission-reviewer-settings'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import { isDegradedAcpPermissionRequest } from '../protocol/acp-permission-requests'
import * as workerApproval from './acp-antigravity-worker-orchestration-approval'
import type { ExternalPermissionReviewContext } from './acp-external-permission-reviewer-context'
import type { ExternalPermissionReviewScriptPreview } from './acp-external-permission-reviewer-script-preview'

export const MAX_CONSECUTIVE_REVIEWER_DENIALS = 3
export const MAX_SESSION_REVIEWER_DENIALS = 20
export const EXTERNAL_PERMISSION_REVIEW_TIMEOUT_MS = 45_000
export const MAX_RAW_INPUT_CHARS = 64_000
export const MAX_TITLE_CHARS = 500

const MAX_SERIALIZE_KEYS = 2_000
const MAX_REASON_CHARS = 240
const MAX_GUIDANCE_CHARS = 320
export const BYPASS_SANDBOX_KEYS = ['BypassSandbox', 'bypass_sandbox', 'bypassSandbox'] as const
// Agents whose non-interactive recipe still permits read tools (e.g. Copilot view/glob/grep) cannot run tool-free reviews.
export const NON_TOOL_FREE_REVIEWER_AGENTS: ReadonlySet<string> = new Set(['copilot'])

export type ExternalPermissionReviewDecision = 'approve' | 'deny' | 'escalate'

export type ExternalPermissionReviewResult = {
  decision: ExternalPermissionReviewDecision
  reason: string
  guidance?: string
  forSession?: boolean
}

export type ExternalPermissionReviewInput = {
  agent: string
  cwd: string
  request: RequestPermissionRequest
  settings: ExternalPermissionReviewerSettings
  context?: ExternalPermissionReviewContext
  scriptPreview?: ExternalPermissionReviewScriptPreview
  signal: AbortSignal
}

export type AcpExternalPermissionReviewer = {
  readSettings: () => ExternalPermissionReviewerSettings | undefined
  review: (input: ExternalPermissionReviewInput) => Promise<ExternalPermissionReviewResult>
  readSavedUserMessages?: (sessionId: string, signal: AbortSignal) => Promise<readonly string[]>
  readSavedLastAssistantMessage?: (sessionId: string, signal: AbortSignal) => Promise<string | null>
}

const reviewResponseSchema = lazyZodSchema(() =>
  z.object({
    decision: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(['approve', 'deny', 'escalate'])),
    reason: z.string().trim().min(1),
    guidance: z.string().trim().nullish(),
    forSession: z.boolean().nullish()
  })
)

export { isPlainRecord as isRecord }

export function readConsistentBooleanField(
  rawInput: Record<string, unknown>,
  keys: readonly string[]
): boolean | null | undefined {
  let found: boolean | undefined
  for (const key of keys) {
    if (!(key in rawInput) || rawInput[key] === undefined) {
      continue
    }
    const value = rawInput[key]
    if (typeof value !== 'boolean' || (found !== undefined && found !== value)) {
      return null
    }
    found = value
  }
  return found
}

export const hasSecurityWarningMetadata = (request: RequestPermissionRequest): boolean =>
  request.options.some(
    (option) => isPlainRecord(option._meta) && 'agy.security.warning' in option._meta
  )

function canonicalizeJsonValue(
  value: unknown,
  budget: { remaining: number },
  seen = new WeakSet<object>()
): unknown {
  if (budget.remaining <= 0) {
    throw new RangeError('Input exceeds review serialization budget')
  }
  if (value === null || typeof value !== 'object') {
    budget.remaining -= typeof value === 'string' ? value.length + 2 : 8
    if (budget.remaining < 0) {
      throw new RangeError('Input exceeds review serialization budget')
    }
    return value
  }
  if (seen.has(value)) {
    throw new TypeError('Circular reference')
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_SERIALIZE_KEYS) {
        throw new RangeError('Array exceeds review size limit')
      }
      budget.remaining -= value.length * 2 + 2
      return value.map((entry) => canonicalizeJsonValue(entry, budget, seen))
    }
    const entries = Object.entries(value)
    if (entries.length > MAX_SERIALIZE_KEYS) {
      throw new RangeError('Object exceeds review field limit')
    }
    budget.remaining -= entries.length * 4 + 2
    if (budget.remaining < 0) {
      throw new RangeError('Input exceeds review serialization budget')
    }
    entries.sort(([a], [b]) => a.localeCompare(b))
    // Null-prototype record preserves own `__proto__` keys losslessly without mutating prototypes.
    const sorted: Record<string, unknown> = Object.create(null)
    for (const [key, entry] of entries) {
      if (entry !== undefined) {
        budget.remaining -= key.length
        sorted[key] = canonicalizeJsonValue(entry, budget, seen)
      }
    }
    return sorted
  } finally {
    seen.delete(value)
  }
}

/** Lossless JSON serialization of `rawInput` (preserving string vs object types), or null when over budget. */
export function serializeExactInput(rawInput: unknown): string | null {
  if (rawInput === undefined) {
    return 'undefined'
  }
  if (rawInput === null) {
    return 'null'
  }
  if (typeof rawInput === 'string') {
    if (rawInput.length > MAX_RAW_INPUT_CHARS) {
      return null
    }
    const encoded = JSON.stringify(rawInput)
    return encoded.length <= MAX_RAW_INPUT_CHARS ? encoded : null
  }
  try {
    const budget = { remaining: MAX_RAW_INPUT_CHARS }
    const serialized = JSON.stringify(canonicalizeJsonValue(rawInput, budget))
    if (typeof serialized !== 'string' || serialized.length > MAX_RAW_INPUT_CHARS) {
      return null
    }
    return serialized
  } catch {
    return null
  }
}

const BOUNDED_EDIT_CONTENT_KEYS: ReadonlySet<string> = new Set([
  'content',
  'Content',
  'CodeContent',
  'ReplacementContent',
  'TargetContent',
  'new_string',
  'old_string',
  'newText',
  'oldText',
  'patch',
  'diff'
])
const MAX_BOUNDED_EDIT_CONTENT_CHARS = 8_000
const BOUNDED_EDIT_HEAD_CHARS = 4_000
const BOUNDED_EDIT_TAIL_CHARS = 2_000

function sliceTail(text: string, limit: number): string {
  if (text.length <= limit) {
    return text
  }
  let start = text.length - limit
  const code = text.charCodeAt(start)
  // Advance past a trailing low surrogate so slicing never produces an unpaired code unit.
  if (code >= 0xdc00 && code <= 0xdfff && start + 1 < text.length) {
    start += 1
  }
  return text.slice(start)
}

function boundEditContentFields(value: unknown, depth: number): unknown {
  if (depth > 3 || !isPlainRecord(value)) {
    return value
  }
  const copy: Record<string, unknown> = Object.create(null)
  for (const [key, entry] of Object.entries(value)) {
    if (
      BOUNDED_EDIT_CONTENT_KEYS.has(key) &&
      typeof entry === 'string' &&
      entry.length > MAX_BOUNDED_EDIT_CONTENT_CHARS
    ) {
      copy[key] = {
        truncated: true,
        totalChars: entry.length,
        head: sliceAtCodeUnitLimit(entry, BOUNDED_EDIT_HEAD_CHARS),
        tail: sliceTail(entry, BOUNDED_EDIT_TAIL_CHARS)
      }
    } else if (isPlainRecord(entry)) {
      copy[key] = boundEditContentFields(entry, depth + 1)
    } else {
      copy[key] = entry
    }
  }
  return copy
}

/** True for Antigravity Auto-mode `default_fallback` and built-in `default_grant` escalations (never `effective_grant`, `policy`, `hook`, or unannotated triggers). */
export function isAntigravityExternalReviewableEscalation(
  request: RequestPermissionRequest
): boolean {
  if (workerApproval.isAntigravityAutoReviewEscalation(request)) {
    return true
  }
  const meta = request._meta
  if (
    !isPlainRecord(meta) ||
    !isPlainRecord(meta.antigravity) ||
    !isPlainRecord(meta.antigravity.autoReview)
  ) {
    return false
  }
  const { autoReview } = meta.antigravity
  if (autoReview.mode !== 'auto' || autoReview.decision !== 'escalated') {
    return false
  }
  return isPlainRecord(autoReview.trigger) && autoReview.trigger.type === 'default_grant'
}

/** Exact JSON for all tools; for oversized `edit` requests only, keeps metadata/paths exact while previewing large content fields. */
export function serializeReviewToolInput(
  toolCall: RequestPermissionRequest['toolCall']
): string | null {
  const exact = serializeExactInput(toolCall.rawInput)
  if (exact !== null) {
    return exact
  }
  if (toolCall.kind !== 'edit' || !isPlainRecord(toolCall.rawInput)) {
    return null
  }
  return serializeExactInput(boundEditContentFields(toolCall.rawInput, 0))
}

/** Fail-closed gate deciding whether an ACP permission request may be evaluated by the external reviewer. */
export function isExternalPermissionReviewEligible(input: {
  settings: ExternalPermissionReviewerSettings | undefined
  agent: string
  permission: AgentChatPermissionChoice
  runningPermission: AgentChatPermissionChoice | null
  latestPick: AgentChatPermissionChoice | undefined
  inPlanMode: boolean
  request: RequestPermissionRequest
  isDialectRequest: boolean
  isSubagent: boolean
  consecutiveDenials: number
  sessionDenials?: number
}): ExternalPermissionReviewerSettings | null {
  const normalized = normalizeExternalPermissionReviewerSettings(input.settings)
  if (!normalized.enabled || !normalized.agentId) {
    return null
  }
  const { toolCall } = input.request
  const title = typeof toolCall.title === 'string' ? toolCall.title.trim() : ''
  const name = typeof toolCall.name === 'string' ? toolCall.name.trim() : ''
  if (
    input.inPlanMode ||
    input.isDialectRequest ||
    input.isSubagent ||
    input.consecutiveDenials >= MAX_CONSECUTIVE_REVIEWER_DENIALS ||
    (input.sessionDenials ?? 0) >= MAX_SESSION_REVIEWER_DENIALS ||
    isDegradedAcpPermissionRequest(input.request) ||
    hasSecurityWarningMetadata(input.request) ||
    (!title && !name) ||
    toolCall.rawInput === undefined ||
    toolCall.rawInput === null ||
    serializeReviewToolInput(toolCall) === null
  ) {
    return null
  }
  if (!input.request.options.some((option) => option.kind === 'allow_once')) {
    return null
  }
  const nativeModes = agentChatPermissionModes(input.agent)?.modes ?? []
  const hasNativeAuto = nativeModes.includes('auto')
  if (!hasNativeAuto) {
    // Respect stricter pending picks and cover only interactive ask/auto/own modes.
    if (input.latestPick !== undefined && input.latestPick !== input.permission) {
      return null
    }
    return input.permission === 'ask' || input.permission === 'auto' || input.permission === 'own'
      ? normalized
      : null
  }
  if (normalized.scope !== 'auto-and-fallback') {
    return null
  }
  // Respect deferred Ask/Accept-Edits picks before delegating Auto fallback requests.
  if (
    input.latestPick !== undefined &&
    input.latestPick !== 'auto' &&
    input.latestPick !== 'full-access'
  ) {
    return null
  }
  // For agents with native Auto (e.g. Antigravity), review confirmed Auto default_fallback and default_grant escalations.
  if (input.permission !== 'auto' || input.runningPermission !== 'auto') {
    return null
  }
  if (input.agent === 'antigravity' && !isAntigravityExternalReviewableEscalation(input.request)) {
    return null
  }
  return normalized
}

function extractStrictJsonObject(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) {
    return null
  }
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (fenced) {
    const inner = fenced[1]!.trim()
    return inner.includes('```') ? null : inner
  }
  return trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed : null
}

const escalate = (reason: string): ExternalPermissionReviewResult => ({
  decision: 'escalate',
  reason
})

/** Fail-closed parser: rejects extra prose or multiple objects and escalates to the user. */
export function parseExternalPermissionReviewOutput(
  rawOutput: string | null | undefined
): ExternalPermissionReviewResult {
  if (typeof rawOutput !== 'string' || !rawOutput.trim()) {
    return escalate('External permission reviewer returned an empty reply.')
  }
  const jsonText = extractStrictJsonObject(rawOutput)
  if (!jsonText) {
    return escalate('External permission reviewer reply did not contain a standalone JSON object.')
  }
  try {
    const parsed = reviewResponseSchema.safeParse(JSON.parse(jsonText))
    if (!parsed.success) {
      return escalate('External permission reviewer returned an invalid decision schema.')
    }
    const normalizedGuidance =
      parsed.data.decision === 'deny' && typeof parsed.data.guidance === 'string'
        ? sliceAtCodeUnitLimit(
            parsed.data.guidance.replace(/\s+/gu, ' ').trim(),
            MAX_GUIDANCE_CHARS
          )
        : ''
    return {
      decision: parsed.data.decision,
      reason: sliceAtCodeUnitLimit(
        parsed.data.reason.replace(/\s+/gu, ' ').trim(),
        MAX_REASON_CHARS
      ),
      ...(normalizedGuidance ? { guidance: normalizedGuidance } : {}),
      ...(parsed.data.decision === 'approve' && parsed.data.forSession === true
        ? { forSession: true }
        : {})
    }
  } catch {
    return escalate('External permission reviewer returned malformed JSON.')
  }
}
