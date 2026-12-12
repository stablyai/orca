import { replacementAgentAccessRequired } from '../spawn/replacement-agent-access'
import { ProjectAgentAccessError } from '../../../agent-launch/access/project-agent-access-error'
import type { AgentAccessStore } from '../../../agent-launch/access/project-agent-access'
import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtySpawnArgs } from './spawn-state'

export function agentPaneReplacementAccessCheck(
  store: AgentAccessStore | null | undefined,
  controller: RuntimePtyController,
  args: Omit<RuntimePtySpawnArgs, 'cols' | 'rows' | 'env' | 'cwd'>,
  prepare: () => Pick<RuntimePtySpawnArgs, 'env' | 'cwd'>,
  useSelectedAccount: boolean
): ((homes?: readonly string[]) => Promise<void> | undefined) | undefined {
  if (!replacementAgentAccessRequired(store ?? undefined, args)) {
    return undefined
  }
  return (homes) => {
    if (!controller.assertReplacementAgentAccess) {
      throw new ProjectAgentAccessError('Agent access: the replacement could not be verified.')
    }
    return controller.assertReplacementAgentAccess(
      {
        ...args,
        ...prepare(),
        cols: 80,
        rows: 24,
        spawnIntent: 'user-resume'
      },
      useSelectedAccount,
      homes
    )
  }
}
