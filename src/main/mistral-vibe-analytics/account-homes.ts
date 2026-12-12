import { homedir } from 'node:os'
import { join } from 'node:path'
import { getManagedDataAccountService } from '../managed-data-accounts/service'
import { hostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'

export async function mistralVibeAnalyticsHomes(): Promise<string[]> {
  const accounts = getManagedDataAccountService()
  const environment = { ...(await hostShellEnvironment()) }
  accounts.restoreOriginalEnvironment(environment)
  const nativeEnvironment = { ...process.env }
  accounts.restoreOriginalEnvironment(nativeEnvironment)
  const homes = [
    environment.VIBE_HOME || join(homedir(), '.vibe'),
    nativeEnvironment.VIBE_HOME || join(homedir(), '.vibe'),
    ...accounts.transcriptEnvironments('mistral-vibe').map((account) => account.VIBE_HOME)
  ]
  return [...new Set(homes.filter((home): home is string => Boolean(home)))]
}
