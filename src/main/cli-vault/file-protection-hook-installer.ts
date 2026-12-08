/**
 * Installs and refreshes the standalone Orca File Protection `PreToolUse` guard hook so Mode 1
 * (`Soft + Scrub`) blocks direct AI reads/greps/cat of protected files across ALL sessions.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readHooksJsonWithRaw } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { getAntigravityHookConfigPath } from '../antigravity/hook-command'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { writePrivateSecretStoreFile } from '../credentials/project-secrets/project-secret-sealing'
import { buildFileProtectionGuardScript } from './file-protection-guard-script'

export { buildFileProtectionGuardScript }

const GUARD_SCRIPT_NAME = 'orca-file-protection-guard.mjs'
const PROFILES_REGISTRY_NAME = 'orca-file-protection-profiles.json'
const ANTIGRAVITY_HOOK_BUNDLE_KEY = 'orca-file-protection'

export function getFileProtectionGuardScriptPath(): string {
  return getSharedManagedScriptPath(GUARD_SCRIPT_NAME)
}

export function getFileProtectionProfilesRegistryPath(): string {
  return getSharedManagedScriptPath(PROFILES_REGISTRY_NAME)
}

function buildAntigravityGuardCommand(scriptPath: string): string {
  if (process.platform === 'win32') {
    return `cmd.exe /d /v:off /c "set ELECTRON_RUN_AS_NODE=1&& "${process.execPath}" "${scriptPath}" antigravity"`
  }
  return `ELECTRON_RUN_AS_NODE=1 "${process.execPath}" "${scriptPath}" antigravity`
}

async function updateProfilesRegistry(
  settingsPath: string,
  softScrubEnabled: boolean
): Promise<boolean> {
  const registryPath = getFileProtectionProfilesRegistryPath()
  const normalizedSettings = path.resolve(settingsPath)
  return inCredentialFileOrder(registryPath, async () => {
    const profiles: Record<string, boolean> = {}
    try {
      const parsed = JSON.parse(await fs.readFile(registryPath, 'utf8')) as {
        profiles?: Record<string, unknown>
      }
      if (parsed?.profiles && typeof parsed.profiles === 'object') {
        for (const [key, val] of Object.entries(parsed.profiles)) {
          if (typeof val !== 'boolean') {
            continue
          }
          const resolvedKey = path.resolve(key)
          if (resolvedKey === normalizedSettings) {
            continue
          }
          const parentExists = await fs
            .stat(path.dirname(resolvedKey))
            .then(() => true)
            .catch(() => false)
          if (parentExists) {
            profiles[resolvedKey] = val
          }
        }
      }
    } catch {
      // First write or corrupt registry; rebuild from current profile.
    }
    profiles[normalizedSettings] = softScrubEnabled
    await writePrivateSecretStoreFile(registryPath, JSON.stringify({ profiles }, null, 2))
    return Object.values(profiles).some(Boolean)
  })
}

export async function syncFileProtectionHooks(
  settingsPath: string,
  softScrubEnabled: boolean
): Promise<void> {
  try {
    const scriptPath = getFileProtectionGuardScriptPath()
    await fs.mkdir(path.dirname(scriptPath), { recursive: true, mode: 0o700 })
    await fs.writeFile(scriptPath, buildFileProtectionGuardScript(), { mode: 0o700 })
    const anyProfileEnabled = await updateProfilesRegistry(settingsPath, softScrubEnabled)

    const hooksJsonPath = getAntigravityHookConfigPath()
    const { config: existingConfig, raw: expectedRaw } = readHooksJsonWithRaw(hooksJsonPath)
    if (!existingConfig) {
      return
    }
    if (expectedRaw === null) {
      try {
        await fs.stat(path.join(os.homedir(), '.gemini'))
      } catch {
        return
      }
    }
    const existing: Record<string, unknown> = { ...existingConfig }

    if (anyProfileEnabled) {
      existing[ANTIGRAVITY_HOOK_BUNDLE_KEY] = {
        PreToolUse: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: buildAntigravityGuardCommand(scriptPath),
                timeout: 5
              }
            ]
          }
        ]
      }
    } else {
      delete existing[ANTIGRAVITY_HOOK_BUNDLE_KEY]
    }

    await writeHooksJsonAsync(hooksJsonPath, existing, { expectedRaw })
  } catch {
    // Non-fatal: never break shield refresh if hooks.json is unwritable.
  }
}
