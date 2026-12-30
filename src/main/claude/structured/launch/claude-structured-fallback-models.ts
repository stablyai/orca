import { seedModels } from './claude-structured-model-catalog'
import { wireClaudeModels, type WireClaudeModel } from './claude-structured-catalog-listing'

// Kept apart from claude-structured-session-options so the boot-time agent definition skips the live option readers.
export function claudeFallbackModelOptions(): WireClaudeModel[] {
  return wireClaudeModels(seedModels())
}
