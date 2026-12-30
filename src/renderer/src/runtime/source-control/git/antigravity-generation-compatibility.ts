import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  requiresAntigravityHeadlessGeneration,
  type AntigravityGenerationRequestInput
} from '../../../../../shared/source-control/ai/generation/antigravity-headless-generation-requirement'
import {
  ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'

export async function antigravityGenerationCompatibilityError(
  environmentId: string,
  operation: 'commitMessage' | 'pullRequest',
  params: AntigravityGenerationRequestInput,
  repo?: Pick<Repo, 'sourceControlAi'> | null
): Promise<string | null> {
  if (!requiresAntigravityHeadlessGeneration(operation, params, repo)) {
    return null
  }
  if (
    await runtimeEnvironmentSupportsCapability(
      environmentId,
      ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY
    )
  ) {
    return null
  }
  return ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
}
