// Chat naming on agy runs each time on a home of its own, never agy's ~/.gemini or Orca's chat home,
// so its session lands in no history anyone reads; Orca removes the home once agy exits.

import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AcpLaunchSpec,
  AcpTextTaskHome,
  AcpPreparedAccount
} from '../../acp/launch/acp-launch-contract'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveAntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { privateChatAccount } from '../profiles/antigravity-profile-session'
import { agyCredentialPresence } from '../login/agy-credential-presence'
import { antigravityKeyringFallbackMarker } from '../credentials/native-credential-backend'
import {
  agySignsInWithPersonalGoogle,
  isAntigravityHostAccountHome
} from '../acp/antigravity-host-acp'
import { agyHomeMayUseFileGateway } from '../login/agy-non-google-auth'
import {
  agyOrcaHomeArgs,
  antigravityAgyNamingAccount,
  antigravityOrcaHomeFolder
} from '../orca-home/antigravity-agy-orca-home'
import {
  isAgySignInSelector,
  scrubAgyOrcaHomeEnvironment
} from '../orca-home/antigravity-agy-orca-home-environment'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { antigravityCanonicalAppDataDir } from '../sessions/antigravity-session-store'

/** A naming run for a chat on agy's own home or one Orca owns, signed in as that chat is. */
export function antigravityChatNamingHome(
  orcaHomeSpec: AcpLaunchSpec,
  chatHome: AgentSessionAccountHome,
  folder: string
): AcpTextTaskHome | null {
  const onAgyHome = isAntigravityHostAccountHome(chatHome)
  if (!onAgyHome && !antigravityOrcaHomeFolder(chatHome)) {
    return null
  }
  const home = { variable: 'GEMINI_HOME', path: folder }
  const chatHomePath = requireLegacyAgentSessionAccountHome(chatHome).path
  // agy finds its own home from the launch env; the chat's pinned path can differ on Windows.
  const chatAppDataDir = (env: Readonly<Record<string, string>>): string =>
    antigravityCanonicalAppDataDir(
      onAgyHome ? join(antigravityUserHome(env), '.gemini') : chatHomePath,
      !onAgyHome
    )
  let selected: AcpPreparedAccount | undefined
  return {
    home,
    spec: {
      ...orcaHomeSpec,
      scrubEnvironment: (env, inherited, auth) => scrubAgyOrcaHomeEnvironment(env, inherited, auth),
      prepareSessionStore: undefined,
      prepareCopyStore: undefined,
      account: antigravityAgyNamingAccount(
        folder,
        chatAppDataDir,
        onAgyHome ? null : chatHomePath,
        () => selected
      ),
      args: (options) => [...orcaHomeSpec.args(options), ...agyOrcaHomeArgs(home)]
    },
    admits: (launch) =>
      admitsAntigravityNaming(onAgyHome, launch, (account) => {
        selected = account
      })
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
  launch: Parameters<AcpTextTaskHome['admits']>[0],
  select?: (account: AcpPreparedAccount) => void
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
  const google = method === 'oauth-personal' || method === 'oauth-business'
  if (google) {
    const account = await privateChatAccount(
      launch.env,
      launch.envToDelete,
      method === 'oauth-business'
    )
    if (account && 'key' in account && account.key) {
      select?.(account)
      return true
    }
  }
  // After a keyring timeout agy may read either store, and a naming home lacks the note saying so.
  if (await exists(antigravityKeyringFallbackMarker(user))) {
    return false
  }
  const presence = await agyCredentialPresence(user, {
    env: resolveProviderChildEnv(launch, process.env)
  })
  return presence === 'present' || (presence === 'absent' && !google)
}
