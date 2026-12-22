import { join } from 'node:path'
import type { AcpSessionModelDiscovery } from '../acp/discovery/acp-model-discovery-policy'
import {
  agentArgTerminatorIndex,
  removeAgentArgOption
} from '../../shared/agent-session/options/launch/agent-session-option-agent-args'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  savedChatAuthIsPersonal,
  savedChatAuthOverridesAgyHost,
  savedChatAuthUsesAgyLogin
} from './antigravity-chat-route'

const AGY_DIR_OPTIONS = [
  '--gemini-dir',
  '--gemini_dir',
  '-gemini-dir',
  '-gemini_dir',
  '--app-data-dir',
  '--app_data_dir',
  '-app-data-dir',
  '-app_data_dir'
] as const

/** Session-based model discovery for agy: lists in a disposable folder without touching chat history. */
export function agySessionModelDiscovery(
  pinnedHome?: string,
  prepareProbe?: (folder: string) => Promise<string[]>
): AcpSessionModelDiscovery {
  return {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    createSessionFolder: agyDiscoveryFolder,
    argsInSessionFolder: async (folder, args, env, options) => {
      const kept = removeAgentArgOption('antigravity', args, AGY_DIR_OPTIONS, undefined, 'required')
      const includeUserGatewayConfig =
        options?.antigravityChatAuth === undefined
          ? undefined
          : pinnedHome !== undefined
            ? savedChatAuthIsPersonal(options.antigravityChatAuth)
            : !savedChatAuthOverridesAgyHost(options.antigravityChatAuth)
      const userHome = antigravityUserHome(env)
      const homeArgs = prepareProbe
        ? await prepareProbe(folder)
        : await agyDiscoveryHomeArgs(folder, pinnedHome ?? join(userHome, '.gemini'), {
            ...(includeUserGatewayConfig === undefined ? {} : { includeUserGatewayConfig }),
            auth: options?.antigravityChatAuth,
            env: resolveProviderChildEnv({ env }, process.env),
            google:
              options?.antigravityChatAuth === undefined
                ? undefined
                : savedChatAuthUsesAgyLogin(options.antigravityChatAuth),
            userHome
          })
      kept.splice(agentArgTerminatorIndex('antigravity', kept), 0, ...homeArgs)
      return kept
    },
    listsCommandsInChatFolder: true
  }
}
