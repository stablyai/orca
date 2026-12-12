import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { codexSystemRequirementsPaths } from './codex-system-requirements-path'
import { macosManagedPreferences } from './macos-managed-preferences'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'

const WINDOWS_MANAGED_SETTINGS_TIMEOUT_MS = 4_000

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

async function readManagedAccountSettings(
  home: string,
  signal?: AbortSignal
): Promise<Record<string, unknown>[]> {
  const settings: Record<string, unknown>[] = []
  const requirements = await codexSystemRequirementsPaths()
  signal?.throwIfAborted()
  const paths = [
    ...requirements,
    process.platform === 'win32'
      ? join(home, 'managed_config.toml')
      : '/etc/codex/managed_config.toml'
  ]
  for (const path of paths) {
    signal?.throwIfAborted()
    try {
      const contents = await readAgentAccessFile(path)
      signal?.throwIfAborted()
      settings.push(parseToml(contents))
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  signal?.throwIfAborted()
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

export async function codexManagedAccountSettings(
  home: string
): Promise<Record<string, unknown>[]> {
  if (process.platform !== 'win32') {
    return readManagedAccountSettings(home)
  }
  const controller = new AbortController()
  try {
    const result = await withTimeoutResult(
      readManagedAccountSettings(home, controller.signal),
      WINDOWS_MANAGED_SETTINGS_TIMEOUT_MS
    )
    if (!result.ok) {
      throw new Error('The managed Codex configuration could not be verified.')
    }
    return result.value
  } finally {
    // A stalled share can finish later; it must not start another read or revive this admission.
    controller.abort()
  }
}
