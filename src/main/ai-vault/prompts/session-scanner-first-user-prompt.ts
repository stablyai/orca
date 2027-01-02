import { isKnownHarnessInjectedUserTurnText } from '#shared/agent-session/journal/harness-injected-user-turns'
import { claudePromptAfterReminders } from '#shared/agent-hook-listener/providers/claude/transcripts/claude-leading-system-reminder'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isEditorContextBlock,
  withoutOtherChats
} from '../parsing/session-scanner-text-normalization'
import { getFirstUserPromptCaptureMode } from './session-scanner-first-user-prompt-capture'
import { stripGrokUserQueryEnvelope } from '../scanners/grok/session-scanner-grok-user-text'
// Import directly to avoid a cycle through the session-scanner-values re-export.
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

// Bound pathological pastes without applying the much smaller list-preview cap.
const FULL_FIRST_USER_PROMPT_SAFETY_LIMIT = 256 * 1024

// Ignore tool/image blocks; providers use several text-block spellings.
const TEXT_LIKE_BLOCK_TYPES = new Set(['text', 'input_text', 'output_text'])

export function shouldCaptureFullFirstUserPrompt(): boolean {
  return getFirstUserPromptCaptureMode() === 'full'
}

/** Preserve prompt newlines for copy/reuse; exclude empty, harness and non-text content. */
export function extractFullFirstUserPromptText(
  value: unknown,
  agent?: AiVaultAgent
): string | null {
  const isBlockList = Array.isArray(value)
  const parts: string[] = []
  for (const item of isBlockList ? value : [value]) {
    const text = firstUserPromptContentItemText(item)
    if (text == null || (isBlockList && isEditorContextBlock(text))) {
      continue
    }
    parts.push(text)
  }
  if (agent !== 'claude') {
    return normalizeFullFirstUserPromptText(parts.join('\n'))
  }
  const wrapper = parts[0]?.match(/^\s*<user_query>/i)?.[0] ?? ''
  if (wrapper) {
    parts[0] = parts[0].slice(wrapper.length)
  }
  return normalizeFullFirstUserPromptText(wrapper + claudePromptAfterReminders(parts))
}

export function normalizeFullFirstUserPromptText(value: string): string | null {
  const unwrapped = stripGrokUserQueryEnvelope(value.replace(/^\uFEFF/, ''))
  const trimmed = withoutOtherChats(unwrapped.trim())
  if (!trimmed) {
    return null
  }
  if (isSuppressedFullFirstUserPrompt(trimmed)) {
    return null
  }
  if (isKnownHarnessInjectedUserTurnText(trimmed)) {
    return null
  }
  // Bound before scanning so a multi-MB paste cannot force a full lowercase copy.
  const bounded = sliceAtCodeUnitLimit(trimmed, FULL_FIRST_USER_PROMPT_SAFETY_LIMIT)
  // The full envelope was stripped before bounding, so this bootstrap check cannot hide a late user_query.
  const lower = bounded.toLowerCase()
  if (lower.startsWith('<user_info>') && !lower.includes('<user_query>')) {
    return null
  }
  return bounded
}

function isSuppressedFullFirstUserPrompt(value: string): boolean {
  const head = value.slice(0, 64).toLowerCase()
  return head.startsWith('# agents.md instructions') || head.startsWith('<instructions>')
}

function firstUserPromptContentItemText(item: unknown): string | null {
  if (typeof item === 'string') {
    return item
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return null
  }
  const record = item as Record<string, unknown>
  const type = typeof record.type === 'string' ? record.type : null
  if (type != null && !TEXT_LIKE_BLOCK_TYPES.has(type)) {
    return null
  }
  if (typeof record.text === 'string' && record.text.length > 0) {
    return record.text
  }
  // Some providers put the body on `content` for text-shaped blocks.
  if (typeof record.content === 'string' && record.content.length > 0) {
    return record.content
  }
  return null
}
