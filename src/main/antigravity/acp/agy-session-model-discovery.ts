import {
  privateChatAccount,
  prepareChatProfile,
  privateTaskEnv
} from '../profiles/antigravity-profile-session'
import { savedChatAuthUsesAgyLogin } from '../chat/antigravity-chat-auth-method'
import { join } from 'node:path'
import type { AcpSessionModelDiscovery } from '../../acp/discovery/acp-model-discovery-policy'
import {
  agentArgTerminatorIndex,
  removeAgentArgOption
} from '#shared/agent-session/options/launch/agent-session-option-agent-args'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import {
  savedChatAuthIsPersonal,
  savedChatAuthOverridesAgyHost
} from '../chat/antigravity-chat-route'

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
export function agySessionModelDiscovery(pinnedHome?: string): AcpSessionModelDiscovery {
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
      const auth = options?.antigravityChatAuth
      const account = savedChatAuthUsesAgyLogin(auth)
        ? await privateChatAccount(env, options?.envToDelete, auth?.method === 'oauth-business')
        : undefined
      const profileDir = await prepareChatProfile(account, options?.version ?? undefined)
      if (profileDir) {
        if (!options?.sessionEnv) {
          throw new Error('Private Antigravity listing environment unavailable.')
        }
        Object.assign(options.sessionEnv, privateTaskEnv(folder))
      }
      const homeArgs = await agyDiscoveryHomeArgs(folder, pinnedHome ?? join(userHome, '.gemini'), {
        ...(includeUserGatewayConfig === undefined ? {} : { includeUserGatewayConfig }),
        env: resolveProviderChildEnv({ env }, process.env),
        userHome,
        profileDir
      })
      kept.splice(agentArgTerminatorIndex('antigravity', kept), 0, ...homeArgs)
      return kept
    },
    listsCommandsInChatFolder: true
  }
}
