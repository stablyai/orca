import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { codexSystemRequirementsPaths } from './codex-system-requirements-path'
import { macosManagedPreferences } from './macos-managed-preferences'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

function managedToml(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') {
    throw new Error('The managed Codex preference is not a string.')
  }
  const encoded = value.trim()
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.toString('base64') !== encoded) {
    throw new Error('The managed Codex preference is not valid base64.')
  }
  return parseToml(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

export async function codexManagedAccountSettings(
  home: string
): Promise<Record<string, unknown>[]> {
  const settings: Record<string, unknown>[] = []
  const paths = [
    ...(await codexSystemRequirementsPaths()),
    process.platform === 'win32'
      ? join(home, 'managed_config.toml')
      : '/etc/codex/managed_config.toml'
  ]
  for (const path of paths) {
    try {
      settings.push(parseToml(await readAgentAccessFile(path)))
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  if (process.platform === 'darwin') {
    const preferences = await macosManagedPreferences('com.openai.codex')
    if (preferences === null) {
      throw new Error('The managed Codex preferences could not be read.')
    }
    for (const preference of preferences) {
      if (!isRecord(preference)) {
        throw new Error('The managed Codex preferences are invalid.')
      }
      for (const key of ['requirements_toml_base64', 'config_toml_base64']) {
        if (Object.hasOwn(preference, key)) {
          settings.push(managedToml(preference[key]))
        }
      }
    }
  }
  return settings
}
