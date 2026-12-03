import {
  readLocalAgentHookAccountFootprint,
  type LocalAgentHookAccountPaths
} from './local-agent-hook-account-footprint'
import { readLocalProviderHookFootprint } from './local-provider-hook-footprint'
import { readManagedHookScriptFootprint } from './managed-hook-script-footprint'
import { combineAgentHookFootprints, type AgentHookFootprint } from './agent-hook-footprint-file'

export function readLocalAgentHookFootprint(paths: LocalAgentHookAccountPaths): AgentHookFootprint {
  function* inspect(): Iterable<AgentHookFootprint> {
    yield readManagedHookScriptFootprint(paths.userHome, paths.dataRoot)
    yield readLocalAgentHookAccountFootprint(paths)
    yield readLocalProviderHookFootprint(paths.userHome)
  }
  return combineAgentHookFootprints(inspect())
}
