// Chat naming on agy runs each time on a home of its own, never agy's ~/.gemini or Topo's chat home,
// so its session lands in no history anyone reads; Topo removes the home once agy exits.

import { stat } from 'node:fs/promises'
import type { AcpLaunchSpec, AcpTextTaskHome } from '../acp/launch/acp-launch-contract'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveAntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { agyCredentialPresence } from './agy-credential-presence'
import { antigravityKeyringFallbackMarker } from './native-credential-backend'
import { agySignsInWithPersonalGoogle, isAntigravityHostAccountHome } from './antigravity-host-acp'
import { agyHomeMayUseFileGateway } from './agy-non-google-auth'
import {
  agyTopoHomeArgs,
  antigravityAgyNamingAccount,
  antigravityTopoHomeFolder
} from './antigravity-agy-topo-home'
import {
  isAgySignInSelector,
  scrubAgyTopoHomeEnvironment
} from './antigravity-agy-topo-home-environment'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { antigravityCanonicalAppDataDir } from './antigravity-session-store'

/** A naming run for a chat on agy's own home or one Topo owns, signed in as that chat is. */
export function antigravityChatNamingHome(
  topoHomeSpec: AcpLaunchSpec,
  chatHome: AgentSessionAccountHome,
  folder: string
): AcpTextTaskHome | null {
  const onAgyHome = isAntigravityHostAccountHome(chatHome)
  if (!onAgyHome && !antigravityTopoHomeFolder(chatHome)) {
    return null
  }
  const home = { variable: 'GEMINI_HOME', path: folder }
  const chatAppDataDir = antigravityCanonicalAppDataDir(
    requireLegacyAgentSessionAccountHome(chatHome).path,
    !onAgyHome
  )
  return {
    home,
    spec: {
      ...topoHomeSpec,
      scrubEnvironment: scrubAgyTopoHomeEnvironment,
      prepareSessionStore: undefined,
      prepareCopyStore: undefined,
      account: antigravityAgyNamingAccount(folder, chatAppDataDir),
      args: (options) => [...topoHomeSpec.args(options), ...agyTopoHomeArgs(home)]
    },
    admits: (launch) => admitsAntigravityNaming(onAgyHome, launch)
  }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** Naming never asks for a keyring unlock, and runs only where its home signs in as the chat. */
export async function admitsAntigravityNaming(
  chatOnAgyHome: boolean,
  launch: Parameters<AcpTextTaskHome['admits']>[0]
): Promise<boolean> {
  const user = antigravityUserHome(launch.env)
  const { method } = resolveAntigravityChatAuthConfig(launch.antigravityChatAuth)
  // Personal chats follow agy's own settings/gateway on both homes; naming runs must not fall back to Google.
  if (
    (chatOnAgyHome &&
      method !== 'gemini-api-key' &&
      method !== 'agent-platform' &&
      method !== 'oauth-personal') ||
    (method === 'oauth-personal' &&
      (launch.envToDelete.some((key) => isAgySignInSelector(key)) ||
        !(await agySignsInWithPersonalGoogle(user)) ||
        (await agyHomeMayUseFileGateway(user, launch.env))))
  ) {
    return false
  }
  // After a keyring timeout agy may read either store, and a naming home lacks the note saying so.
  if (await exists(antigravityKeyringFallbackMarker(user))) {
    return false
  }
  const presence = await agyCredentialPresence(user, {
    env: resolveProviderChildEnv(launch, process.env)
  })
  const google = method === 'oauth-personal' || method === 'oauth-business'
  return presence === 'present' || (presence === 'absent' && !google)
}
