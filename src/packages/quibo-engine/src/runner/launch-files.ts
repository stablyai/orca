import type { Definition } from '../contracts'
import { writeDefinitions } from './orca/definition-files'
import type { Exec } from './orca/orca-cli'
import { installSecretGuard } from './secret-guard-settings'

/** What an agent finds in its workspace when it starts. */
export async function writeLaunchFiles(
  exec: Exec,
  workspace: string,
  definitions: Definition[]
): Promise<void> {
  await writeDefinitions(workspace, definitions)
  await installSecretGuard(exec, workspace)
}
