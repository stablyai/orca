import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { AgentSessionModelOption } from '../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'

export function requireListedVibeModel(
  models: AgentSessionModelOption[],
  model: string,
  effort?: string
): void {
  const selected = models.find((row) => row.id === model)
  if (!selected) {
    throw new OrchestrationError(
      'invalid_argument',
      `Mistral Vibe does not list model ${model} for this launch.`
    )
  }
  if (effort && !selected.efforts.some((level) => level.value === effort)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Mistral Vibe model ${model} does not list thinking level ${effort}.`
    )
  }
}
