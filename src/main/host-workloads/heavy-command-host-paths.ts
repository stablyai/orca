import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { hostTerminalPolicyPath } from '../daemon/admission/host-terminal-policy'
import { profileStateAccessMachineIdentity } from '../persistence/profile-state/access/profile-state-access-identity'
import { heavyCommandPaths, type HeavyCommandPaths } from './heavy-command-paths'

export function heavyCommandHostPaths(): HeavyCommandPaths {
  const paths = heavyCommandPaths()
  const terminalPolicy = hostTerminalPolicyPath(homedir(), profileStateAccessMachineIdentity())
  return {
    ...paths,
    policy:
      terminalPolicy === null
        ? join(paths.directory, 'policy.json')
        : join(dirname(terminalPolicy), 'heavy-commands.json')
  }
}
