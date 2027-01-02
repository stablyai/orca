import { describe, expect, it } from 'vitest'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import { externalPermissionReviewCacheKey } from './acp-external-permission-reviewer-gate'
import { normalizeReviewUserText } from './acp-external-permission-reviewer-journal'
import {
  isAntigravityExternalReviewableEscalation,
  isExternalPermissionReviewEligible,
  MAX_RAW_INPUT_CHARS,
  serializeReviewToolInput
} from './acp-external-permission-reviewer-protocol'

function makeEditRequest(
  path: string,
  content: string,
  triggerType: string
): RequestPermissionRequest {
  return {
    sessionId: 'session-1',
    toolCall: {
      toolCallId: 'tool-1',
      title: `File ${path}`,
      kind: 'edit',
      rawInput: { tool: 'write_file', arguments: { path, content } }
    },
    options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
    ],
    _meta: {
      antigravity: {
        autoReview: {
          decision: 'escalated',
          mode: 'auto',
          trigger: { type: triggerType, detail: 'write_file(/)' }
        }
      }
    }
  }
}

describe('external permission reviewer default_grant and large edit handling', () => {
  it('reviews Antigravity default_grant edits with bounded previews and preserves worker task paths', () => {
    const out =
      '/Users/example/Library/Application Support/orca/chat-scratch/run-1/wave2/03-audit-plane-openproject.md'
    const largeEdit = makeEditRequest(
      out,
      `# Head\n${'a'.repeat(MAX_RAW_INPUT_CHARS + 5_000)}\n# Tail`,
      'default_grant'
    )
    const effective = makeEditRequest(out, 'ok', 'effective_grant')
    const base = {
      settings: { enabled: true, scope: 'auto-and-fallback' as const, agentId: 'codex' },
      agent: 'antigravity',
      permission: 'auto' as const,
      runningPermission: 'auto' as const,
      latestPick: undefined,
      inPlanMode: false,
      isDialectRequest: false,
      isSubagent: false,
      consecutiveDenials: 0
    }
    expect(isAntigravityExternalReviewableEscalation(largeEdit)).toBe(true)
    expect(isAntigravityExternalReviewableEscalation(effective)).toBe(false)
    expect(isExternalPermissionReviewEligible({ ...base, request: largeEdit })?.agentId).toBe(
      'codex'
    )
    expect(isExternalPermissionReviewEligible({ ...base, request: effective })).toBeNull()

    const bounded = serializeReviewToolInput(largeEdit.toolCall)
    expect(bounded).toContain(out)
    expect(bounded).toContain('"truncated":true')
    expect(bounded).toContain('# Head')
    expect(bounded).toContain('# Tail')
    expect(externalPermissionReviewCacheKey(largeEdit, '/workspace')).toBeNull()

    const oversizedExecute: RequestPermissionRequest['toolCall'] = {
      toolCallId: 'tool-2',
      title: 'Oversized execute',
      kind: 'execute',
      rawInput: { CommandLine: 'x'.repeat(MAX_RAW_INPUT_CHARS + 1) }
    }
    expect(serializeReviewToolInput(oversizedExecute)).toBeNull()

    const workerPrompt = `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n${'CLI docs.\n'.repeat(650)}\n=== TASK ===\nWrite report strictly to:\n${out}`
    const normalized = normalizeReviewUserText(workerPrompt)
    expect(normalized).toContain('[Dispatched Orca worker task]')
    expect(normalized).toContain(out)
  })
})
