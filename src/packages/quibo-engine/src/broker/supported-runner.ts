import type { EngineConfig } from '../contracts'
import { orcaRunnerOptions } from '../runner/orca/runner-options'

/** Why agents of this engine cannot be started without this computer's credentials, or null. */
export function unsupportedRunner(config: EngineConfig): string | null {
  if (config.runner !== 'orca') {
    return 'This engine does not start its agents in Quibo, so it cannot keep secrets away from them'
  }
  const { data } = orcaRunnerOptions.safeParse(config.options.orcaRunner)
  return data?.agent === 'claude'
    ? null
    : 'Quibo can keep secrets away from Claude Code only, and this engine starts another agent'
}
