import { join } from 'node:path'
import {
  applicationHomePath,
  kairoAgentHookFileName
} from '../../../../shared/app-lifecycle/identity/application-home'

// Parallel Kairo instances must share one user-wide script path, apart from Orca's.
export function getSharedManagedScriptPath(scriptFileName: string): string {
  return join(applicationHomePath(), 'agent-hooks', kairoAgentHookFileName(scriptFileName))
}
