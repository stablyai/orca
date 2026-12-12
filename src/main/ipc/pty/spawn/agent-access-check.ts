import { preparedPtyAgentAccess } from '../../../agent-launch/access/project-agent-access-pty'
import { deleteEnvKeys } from '../../../../shared/runtime/install-sibling-require'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'

export function ptyAgentAccessCheck(input: Parameters<typeof preparedPtyAgentAccess>[0]) {
  const check = preparedPtyAgentAccess(input)
  return async (
    spawn: PtySpawnOptions,
    shell: AgentStartupShell,
    codexHomes?: readonly string[]
  ): Promise<void> => {
    await check(spawn, shell)
    for (const home of new Set(codexHomes)) {
      const env = { ...spawn.env }
      deleteEnvKeys(env, ['CODEX_HOME', 'ORCA_CODEX_HOME'])
      env.CODEX_HOME = env.ORCA_CODEX_HOME = home
      await preparedPtyAgentAccess({
        ...input,
        selectedCodexHomePath: home,
        skipCodexHomeEnv: false,
        stripInheritedOrcaCodexHome: false,
        cleanupSessionId: undefined
      })(
        {
          ...spawn,
          env,
          envToDelete: spawn.envToDelete?.filter(
            (key) =>
              !['CODEX_HOME', 'ORCA_CODEX_HOME'].includes(
                process.platform === 'win32' ? key.toUpperCase() : key
              )
          )
        },
        shell
      )
    }
  }
}
