// agy acp reports raw model MaxTokens (1,048,576) in usage_update.size for Gemini models even
// though backend auto-compaction fires at ~500k tokens.
export const ANTIGRAVITY_GEMINI_EFFECTIVE_CONTEXT_WINDOW = 500_000
const ANTIGRAVITY_RAW_ONE_MILLION_WINDOW = 1_000_000

const NON_GEMINI_MODEL_PATTERN = /(?:claude|opus|sonnet|haiku|\bgpt-|\bo[134]\b)/i
const GEMINI_MODEL_PATTERN = /(?:gemini|neon|carbon|hydrogen|orchestrator)/i

export function isAntigravityGeminiModel(modelId: string | undefined): boolean {
  if (!modelId) {
    return false
  }
  const trimmed = modelId.trim()
  if (!trimmed || NON_GEMINI_MODEL_PATTERN.test(trimmed)) {
    return false
  }
  return GEMINI_MODEL_PATTERN.test(trimmed)
}

export function normalizeAntigravityContextWindow(
  windowTokens: number,
  modelId: string | undefined
): number {
  if (windowTokens >= ANTIGRAVITY_RAW_ONE_MILLION_WINDOW && isAntigravityGeminiModel(modelId)) {
    return ANTIGRAVITY_GEMINI_EFFECTIVE_CONTEXT_WINDOW
  }
  return windowTokens
}
