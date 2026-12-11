import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResolvedSettings } from '@anthropic-ai/claude-agent-sdk'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { readExternalClaudePolicy } from './claude-external-policy-read'
import { claudeManagedSettingsFile } from '../../configuration/claude-managed-settings-file'

async function absent(path: string): Promise<boolean> {
  try {
    await access(path)
    return false
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return true
    }
    throw error
  }
}

export async function requireExternalClaudePolicy(
  cwd: string,
  configDir: string,
  env: Record<string, string>,
  read: (
    cwd: string,
    configDir: string,
    env: Record<string, string>
  ) => Promise<ResolvedSettings> = readExternalClaudePolicy
): Promise<void> {
  // Managed hooks survive --settings disableAllHooks; parent policy cannot override them.
  const settings = await read(cwd, configDir, env)
  const machineFile = claudeManagedSettingsFile(env)
  const unmanaged =
    settings.machinePolicy?.didNotLoad === false &&
    !settings.sources.some(
      (source) => source.source === 'managed' && Object.keys(source.settings).length > 0
    ) &&
    (await absent(join(configDir, 'remote-settings.json'))) &&
    (await absent(machineFile)) &&
    (await absent(join(machineFile, '..', 'managed-settings.d')))
  if (!unmanaged) {
    throw new Error('External A2A cannot run with inherited or unverifiable Claude managed policy')
  }
}
