import { join } from 'node:path'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { getManagedDataAccountService } from '../managed-data-accounts/service'
import { overlayManagedDataAccountEnvironment } from '../managed-data-accounts/launch-environment'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const directory = directoryAccountBinding('VIBE_HOME', (home) => join(home, '.vibe'))

export const mistralVibeAccountBinding: AcpAccountBinding = {
  ...directory,
  resolve: (input) => {
    const service = getManagedDataAccountService()
    const env = { ...process.env, ...input.launchEnv }
    service.restoreOriginalEnvironment(env)
    return directory.resolve({
      ...input,
      launchEnv: {
        ...env,
        VIBE_HOME: env.VIBE_HOME ?? '',
        ...service.launchEnvironment('mistral-vibe')
      }
    })
  },
  environment: (home, env) => {
    const service = getManagedDataAccountService()
    const restored = { ...env }
    service.restoreOriginalEnvironment(restored)
    const managed = isLegacyAgentSessionAccountHome(home)
      ? service.environmentForHome('mistral-vibe', home.path)
      : null
    if (managed) {
      overlayManagedDataAccountEnvironment(service, restored, 'mistral-vibe', managed)
    }
    return directory.environment(home, restored)
  }
}
