import { mergeCommandEnvironment } from '../../../shared/shell/launch/command-environment'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import { managedGenerationBinary } from '../execution/managed-generation-binary'
import type { DiscoverModelsLocalInput } from './commit-message-model-discovery'

export async function modelDiscoveryCommand(
  input: DiscoverModelsLocalInput,
  plan: CommitMessagePlan
) {
  // Chats and text tasks run Orca's copy of an agent the user hasn't installed (#53831); listing its models must too.
  const managed = input.agentCommandOverride?.trim()
    ? null
    : await managedGenerationBinary(
        input.agentId,
        plan,
        {
          kind: 'local',
          cwd: input.options.cwd ?? '',
          env: input.env,
          wslDistro: input.options.wslDistro
        },
        // Discovery spawns with useCwdForNative: false and its host cache shares native results
        // across workspaces; resolution must not depend on the workspace either.
        false
      )

  const env = mergeCommandEnvironment(
    input.env,
    plan.env,
    input.options.wslDistro ? 'linux' : process.platform
  )
  return { binary: managed ?? input.binary, env }
}
