/**
 * Installs and refreshes the standalone Orca File Protection `PreToolUse` guard hook so Mode 1
 * (`Soft + Scrub`) blocks direct AI reads/greps/cat of protected files across ALL sessions.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readHooksJsonWithRaw } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { getAntigravityHookConfigPath } from '../antigravity/hook-command'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { writePrivateSecretStoreFile } from '../credentials/project-secrets/project-secret-sealing'
import { acquireSkillInstallLock } from '../skills/transaction-state/skill-install-lock'
import { buildFileProtectionGuardScript } from './file-protection-guard-script'

export { buildFileProtectionGuardScript }

const GUARD_SCRIPT_NAME = 'orca-file-protection-guard.mjs'
const PROFILES_REGISTRY_NAME = 'orca-file-protection-profiles.json'
const ANTIGRAVITY_HOOK_BUNDLE_KEY = 'orca-file-protection'
const LOCK_ATTEMPTS = 3
const LOCK_TIMEOUT_MS = 5_000
const LOCK_RETRY_BACKOFF_MS = 200

export type SyncFileProtectionHooksResult = { ok: true } | { ok: false; error: string }

async function writeExecutableScriptAtomically(scriptPath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(scriptPath), { recursive: true, mode: 0o700 })
  const tmpPath = `${scriptPath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  try {
    const handle = await fs.open(tmpPath, 'wx', 0o700)
    try {
      await handle.writeFile(content, 'utf8')
      if (process.platform !== 'win32') {
        await handle.chmod(0o700)
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fs.rename(tmpPath, scriptPath)
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
  }
}

async function acquireRegistryLockWithRetry(lockPath: string): Promise<() => Promise<void>> {
  let lastError: unknown
  for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt += 1) {
    try {
      return await acquireSkillInstallLock({ path: lockPath, timeoutMs: LOCK_TIMEOUT_MS })
    } catch (error) {
      lastError = error
      if (attempt < LOCK_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_BACKOFF_MS * attempt))
      }
    }
  }
  throw lastError
}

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

async function readExistingRegistryRaw(
  registryPath: string
): Promise<{ raw: string | null; existed: boolean }> {
  try {
    return { raw: await fs.readFile(registryPath, 'utf8'), existed: true }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { raw: null, existed: false }
    }
    throw error
  }
}

async function restoreRegistryLocked(
  registryPath: string,
  previous: { raw: string | null; existed: boolean }
): Promise<void> {
  if (previous.raw !== null) {
    await writePrivateSecretStoreFile(registryPath, previous.raw).catch(() => {})
  } else if (!previous.existed) {
    await fs.rm(registryPath, { force: true }).catch(() => {})
  }
}

async function restoreHooksBundleSafely(
  hooksJsonPath: string,
  previousBundle: unknown
): Promise<void> {
  await inCredentialFileOrder(hooksJsonPath, async () => {
    const release = await acquireRegistryLockWithRetry(`${hooksJsonPath}.lock`).catch(() => null)
    try {
      const { config: currentConfig, raw: currentRaw } = readHooksJsonWithRaw(hooksJsonPath)
      if (!currentConfig) {
        return
      }
      const restored: Record<string, unknown> = { ...currentConfig }
      if (previousBundle !== undefined) {
        restored[ANTIGRAVITY_HOOK_BUNDLE_KEY] = previousBundle
      } else {
        delete restored[ANTIGRAVITY_HOOK_BUNDLE_KEY]
      }
      await writeHooksJsonAsync(hooksJsonPath, restored, { expectedRaw: currentRaw })
    } finally {
      await release?.()
    }
  }).catch(() => {})
}

async function buildNextProfilesRegistry(
  settingsPath: string,
  softScrubEnabled: boolean,
  existingRaw: string | null
): Promise<{ raw: string; anyProfileEnabled: boolean }> {
  const normalizedSettings = path.resolve(settingsPath)
  const profiles: Record<string, boolean> = {}
  if (existingRaw !== null) {
    try {
      const parsed = JSON.parse(existingRaw) as {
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
      // Corrupt registry; rebuild from current profile.
    }
  }
  profiles[normalizedSettings] = softScrubEnabled
  return {
    raw: JSON.stringify({ profiles }, null, 2),
    anyProfileEnabled: Object.values(profiles).some(Boolean)
  }
}

export async function syncFileProtectionHooks(
  settingsPath: string,
  softScrubEnabled: boolean
): Promise<SyncFileProtectionHooksResult> {
  try {
    const scriptPath = getFileProtectionGuardScriptPath()
    const registryPath = getFileProtectionProfilesRegistryPath()

    return await inCredentialFileOrder(registryPath, async () => {
      await writeExecutableScriptAtomically(scriptPath, buildFileProtectionGuardScript())
      const release = await acquireRegistryLockWithRetry(`${registryPath}.lock`)
      try {
        const previousRegistry = await readExistingRegistryRaw(registryPath)
        const nextRegistry = await buildNextProfilesRegistry(
          settingsPath,
          softScrubEnabled,
          previousRegistry.raw
        )

        const hooksJsonPath = getAntigravityHookConfigPath()
        const { config: existingConfig, raw: expectedRaw } = readHooksJsonWithRaw(hooksJsonPath)
        if (!existingConfig) {
          return { ok: false, error: 'Antigravity hooks.json could not be parsed.' }
        }
        if (expectedRaw === null) {
          const hasGeminiDir = await fs
            .stat(path.join(os.homedir(), '.gemini'))
            .then(() => true)
            .catch(() => false)
          if (!hasGeminiDir) {
            await writePrivateSecretStoreFile(registryPath, nextRegistry.raw)
            return { ok: true }
          }
        }
        const existing: Record<string, unknown> = { ...existingConfig }

        if (nextRegistry.anyProfileEnabled) {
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

        if (softScrubEnabled) {
          await writePrivateSecretStoreFile(registryPath, nextRegistry.raw)
          try {
            await writeHooksJsonAsync(hooksJsonPath, existing, { expectedRaw })
          } catch (error) {
            await restoreRegistryLocked(registryPath, previousRegistry)
            throw error
          }
        } else {
          // Keep registry enabled until hooks.json commits so concurrent hooks cannot bypass checks.
          await writeHooksJsonAsync(hooksJsonPath, existing, { expectedRaw })
          try {
            await writePrivateSecretStoreFile(registryPath, nextRegistry.raw)
          } catch (error) {
            await restoreRegistryLocked(registryPath, previousRegistry)
            await restoreHooksBundleSafely(
              hooksJsonPath,
              existingConfig[ANTIGRAVITY_HOOK_BUNDLE_KEY]
            )
            throw error
          }
        }
        return { ok: true }
      } finally {
        await release()
      }
    })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
