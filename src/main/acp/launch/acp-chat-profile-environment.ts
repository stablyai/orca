import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentProfileAgent } from '../../../shared/agent-launch/profiles/agent-profiles'
import { hermesProfileRoot } from '../../../shared/agent-launch/startup/hermes-profile'
import { hermesProfileIsLive } from '../../../shared/hermes/hermes-active-profile-home'

/** A chat's selected profile changes the agent home its process starts on. */
export async function acpChatProfileEnvironment(
  agent: AgentProfileAgent,
  profile: string,
  env: Readonly<Record<string, string>>,
  accountHome: AgentSessionAccountHome
): Promise<Record<string, string>> {
  switch (agent) {
    case 'omp':
      return { OMP_PROFILE: profile }
    case 'hermes': {
      const accountPath = 'path' in accountHome ? accountHome.path : ''
      const currentHome =
        env.HERMES_HOME?.trim() ||
        accountPath.trim() ||
        join(env.HOME ?? env.USERPROFILE ?? homedir(), '.hermes')
      const root = hermesProfileRoot(currentHome)
      if (profile === 'default') {
        return { HERMES_HOME: root }
      }
      const home = join(root, 'profiles', profile)
      if (!(await hermesProfileIsLive(home))) {
        throw new Error(
          `Hermes profile '${profile}' does not exist. Create it with: hermes profile create ${profile}`
        )
      }
      return { HERMES_HOME: home }
    }
    case 'codex':
      return {}
  }
}
