import type { GatedUsageProvider, InternalRateLimitState } from './service-types'
import { shouldSkipAutomatedFetch } from './failure-backoff'

export type FullCycleSiblingGates = {
  kimiDisabled: boolean
  miniMaxDisabled: boolean
  grokDisabled: boolean
  geminiDisabled: boolean
  cursorDisabled: boolean
  ollamaDisabled: boolean
  zcodeSkipped: boolean
  mistralVibeSkipped: boolean
}

export function resolveFullCycleSiblingGates(
  isBlocked: (provider: GatedUsageProvider) => boolean,
  force: boolean,
  current: InternalRateLimitState,
  zcodeBlockedBeforeProbe: boolean,
  zcodeMissingCredential: boolean
): FullCycleSiblingGates {
  const zcodeSkipped = zcodeBlockedBeforeProbe || zcodeMissingCredential || isBlocked('zcode')
  return {
    kimiDisabled: isBlocked('kimi'),
    miniMaxDisabled: isBlocked('minimax'),
    grokDisabled: isBlocked('grok'),
    geminiDisabled: isBlocked('gemini'),
    cursorDisabled: isBlocked('cursor'),
    ollamaDisabled: isBlocked('ollama'),
    zcodeSkipped,
    mistralVibeSkipped:
      isBlocked('mistral-vibe') ||
      (!force && shouldSkipAutomatedFetch('mistral-vibe', current.mistralVibe))
  }
}
