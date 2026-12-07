/**
 * Runtime state for Hybrid Agent File Protection & OS-level Agent Secret Shield:
 * - Mode 1 (`soft-scrub`): blocks direct AI tool access via PreToolUse hooks and primes Orca's
 *   output scrubber (`rememberKnownSecretValue`) with values from protected `.env` files.
 * - Mode 2 (`hard`): surgically hides selected `$HOME` credential paths, custom CLI native paths,
 *   and `hard`-matched workspace files via `bwrap` (Linux) or `sandbox-exec` (macOS).
 *
 * Settings persist to `<userData>/cli-vault/shield-settings.json` and are synchronized from disk
 * on demand so early desktop launches and daemon-hosted spawns always observe live Shield policy.
 */
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  buildBubblewrapSandboxCommand,
  buildSeatbeltSandboxCommand,
  collectSensitiveCredentialEntries,
  collectSensitiveCredentialEntriesSync,
  isSafeRelativeHomeSubpath,
  probeAgentSecretSandbox,
  probeAgentSecretSandboxBackendSync,
  scanWorkspaceProtectedFilesSync,
  type AgentSecretSandboxBackend,
  type AgentSecretSandboxStatus,
  type SandboxHiddenEntry
} from '../../shared/agent-secrets/agent-secret-sandbox'
import {
  createDefaultAgentSecretShieldConfig,
  extractDotenvSecretValues,
  normalizeAgentSecretShieldConfig,
  type AgentSecretShieldConfig
} from '../../shared/agent-secrets/file-protection-rules'
import {
  evaluateAgentToolFileAccess,
  type ToolFileProtectionDecision
} from '../../shared/agent-secrets/file-protection-tool-guard'
import { rememberKnownSecretValue } from '../../shared/observability/known-secret-values'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { writePrivateSecretStoreFile } from '../credentials/project-secrets/project-secret-sealing'
import { cliVaultStore } from './cli-vault-store'
import { syncFileProtectionHooks } from './file-protection-hook-installer'

const SHIELD_SETTINGS_FILE = path.join('cli-vault', 'shield-settings.json')
const SHIELD_RUNTIME_PATHS_FILE = path.join('cli-vault', 'shield-runtime-paths.json')
const MAX_SCRUB_FILE_BYTES = 256 * 1024
const SCRUB_PRIME_TTL_MS = 30_000

const snapshot = {
  config: createDefaultAgentSecretShieldConfig(),
  backend: 'none' as AgentSecretSandboxBackend,
  hiddenEntries: [] as SandboxHiddenEntry[],
  orcaVaultDirs: [] as string[],
  customHomeSubpaths: [] as string[],
  settingsMtimeMs: null as number | null,
  runtimePathsMtimeMs: null as number | null,
  lastPersistedRuntimePathsJson: null as string | null,
  initialized: false
}

const lastScrubPrimeByCwd = new Map<string, number>()

function shieldFilePath(relativePath: string): string | null {
  try {
    return path.join(getProfileUserDataPath(), relativePath)
  } catch {
    const envPath = process.env.ORCA_USER_DATA_PATH?.trim()
    return envPath ? path.join(path.resolve(envPath), relativePath) : null
  }
}

function effectiveVaultDirs(explicitDirs: readonly string[] = []): string[] {
  if (explicitDirs.length > 0) {
    return [...explicitDirs]
  }
  if (snapshot.orcaVaultDirs.length > 0) {
    return snapshot.orcaVaultDirs
  }
  const cliDir = shieldFilePath('cli-vault')
  const apiDir = shieldFilePath('api-keys')
  return cliDir && apiDir ? [cliDir, apiDir] : []
}

function readRuntimePathsFromDiskSync(): void {
  const filePath = shieldFilePath(SHIELD_RUNTIME_PATHS_FILE)
  const mtimeMs = filePath ? readMtimeSync(filePath) : null
  if (!filePath || mtimeMs === null || snapshot.runtimePathsMtimeMs === mtimeMs) {
    return
  }
  try {
    const rec = JSON.parse(fsSync.readFileSync(filePath, 'utf8')) as Record<string, unknown> | null
    if (rec && typeof rec === 'object') {
      if (Array.isArray(rec.orcaVaultDirs)) {
        snapshot.orcaVaultDirs = rec.orcaVaultDirs.filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0
        )
      }
      if (Array.isArray(rec.customHomeSubpaths)) {
        snapshot.customHomeSubpaths = [
          ...new Set(
            rec.customHomeSubpaths
              .filter(
                (v): v is string => typeof v === 'string' && isSafeRelativeHomeSubpath(v.trim())
              )
              .map((v) => v.trim())
          )
        ].sort()
      }
    }
    snapshot.runtimePathsMtimeMs = mtimeMs
  } catch {
    // Optional cross-process cache; built-in defaults still apply.
  }
}

export function syncAgentSecretShieldRuntimeSync(options: { probeBackend?: boolean } = {}): void {
  const filePath = shieldFilePath(SHIELD_SETTINGS_FILE)
  if (filePath) {
    try {
      const st = fsSync.statSync(filePath)
      if (!snapshot.initialized || snapshot.settingsMtimeMs !== st.mtimeMs) {
        snapshot.config = normalizeAgentSecretShieldConfig(
          JSON.parse(fsSync.readFileSync(filePath, 'utf8'))
        )
        snapshot.settingsMtimeMs = st.mtimeMs
        snapshot.initialized = true
      }
    } catch (error) {
      const isMissing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
      if (!snapshot.initialized || (isMissing && snapshot.settingsMtimeMs !== null)) {
        snapshot.config = createDefaultAgentSecretShieldConfig()
        snapshot.settingsMtimeMs = isMissing ? null : snapshot.settingsMtimeMs
        snapshot.initialized = true
      }
    }
  }
  readRuntimePathsFromDiskSync()
  if (options.probeBackend && snapshot.config.enabled && snapshot.backend === 'none') {
    snapshot.backend = probeAgentSecretSandboxBackendSync()
  }
}

function readMtimeSync(filePath: string): number | null {
  try {
    return fsSync.statSync(filePath).mtimeMs
  } catch {
    return null
  }
}

async function collectRegisteredCustomHomeSubpaths(): Promise<string[]> {
  try {
    const listed = await cliVaultStore().list()
    if (!listed.ok) {
      return snapshot.customHomeSubpaths
    }
    return [
      ...new Set(
        listed.value
          .map((e) => (e.provider === 'custom' ? e.customConfig?.nativePath.trim() : undefined))
          .filter((p): p is string => Boolean(p) && isSafeRelativeHomeSubpath(p!))
      )
    ].sort()
  } catch {
    return snapshot.customHomeSubpaths
  }
}

async function persistRuntimePathsBestEffort(
  orcaVaultDirs: readonly string[],
  customHomeSubpaths: readonly string[]
): Promise<void> {
  const filePath = shieldFilePath(SHIELD_RUNTIME_PATHS_FILE)
  const serialized = JSON.stringify({ orcaVaultDirs, customHomeSubpaths }, null, 2)
  if (!filePath || serialized === snapshot.lastPersistedRuntimePathsJson) {
    return
  }
  try {
    await writePrivateSecretStoreFile(filePath, serialized)
    snapshot.lastPersistedRuntimePathsJson = serialized
    snapshot.runtimePathsMtimeMs = readMtimeSync(filePath)
  } catch {
    // Best-effort cross-process cache; never fail status checks.
  }
}

export function getAgentSecretShieldConfigSnapshot(): AgentSecretShieldConfig {
  if (!snapshot.initialized) {
    syncAgentSecretShieldRuntimeSync()
  }
  return snapshot.config
}

export function isSoftFileProtectionActive(): boolean {
  const { softScrubEnabled, fileRules } = getAgentSecretShieldConfigSnapshot()
  return softScrubEnabled && fileRules.some((r) => r.enabled && r.mode !== 'allow')
}

export function evaluateAgentToolFileProtection(
  toolName: string,
  input: unknown
): ToolFileProtectionDecision {
  const { softScrubEnabled, fileRules } = getAgentSecretShieldConfigSnapshot()
  return softScrubEnabled
    ? evaluateAgentToolFileAccess(toolName, input, fileRules)
    : { allowed: true }
}

export async function primeSoftScrubSecretsForWorkspace(cwd: string | undefined): Promise<void> {
  if (!cwd || !snapshot.config.softScrubEnabled) {
    return
  }
  const normalizedCwd = path.resolve(cwd)
  const now = Date.now()
  if (now - (lastScrubPrimeByCwd.get(normalizedCwd) ?? -Infinity) < SCRUB_PRIME_TTL_MS) {
    return
  }
  lastScrubPrimeByCwd.set(normalizedCwd, now)
  const { softScrubFiles } = scanWorkspaceProtectedFilesSync(
    normalizedCwd,
    snapshot.config.fileRules
  )
  await Promise.all(
    softScrubFiles.map(async (filePath) => {
      try {
        const st = await fs.stat(filePath)
        if (st.isFile() && st.size > 0 && st.size <= MAX_SCRUB_FILE_BYTES) {
          extractDotenvSecretValues(await fs.readFile(filePath, 'utf8')).forEach(
            rememberKnownSecretValue
          )
        }
      } catch {
        // Ignore unreadable or transient files.
      }
    })
  )
}

export async function refreshAgentSecretShieldRuntime(
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  syncAgentSecretShieldRuntimeSync()
  const settingsFile = shieldFilePath(SHIELD_SETTINGS_FILE)
  if (settingsFile) {
    void syncFileProtectionHooks(settingsFile, snapshot.config.softScrubEnabled)
  }
  const resolvedVaultDirs = effectiveVaultDirs(orcaVaultDirs)
  const customHomeSubpaths = await collectRegisteredCustomHomeSubpaths()
  snapshot.orcaVaultDirs = resolvedVaultDirs
  snapshot.customHomeSubpaths = customHomeSubpaths
  void persistRuntimePathsBestEffort(resolvedVaultDirs, customHomeSubpaths)

  const [status, entries] = await Promise.all([
    probeAgentSecretSandbox(resolvedVaultDirs, snapshot.config, customHomeSubpaths),
    collectSensitiveCredentialEntries({
      orcaVaultDirs: resolvedVaultDirs,
      disabledHomeSubpaths: snapshot.config.disabledHomeSubpaths,
      extraHomeSubpaths: customHomeSubpaths
    })
  ])
  snapshot.backend = status.available ? status.backend : 'none'
  snapshot.hiddenEntries = entries
  return {
    ...status,
    enabled: status.available && snapshot.config.enabled,
    config: snapshot.config
  }
}

export async function updateAgentSecretShieldConfig(
  patch: Partial<AgentSecretShieldConfig>,
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  syncAgentSecretShieldRuntimeSync()
  const settingsFile = shieldFilePath(SHIELD_SETTINGS_FILE)
  if (!settingsFile) {
    throw new Error('Unable to resolve Orca userData directory for Secret Shield settings.')
  }
  const nextConfig = normalizeAgentSecretShieldConfig({ ...snapshot.config, ...patch })
  await writePrivateSecretStoreFile(
    settingsFile,
    JSON.stringify({ version: 2, ...nextConfig }, null, 2)
  )
  snapshot.config = nextConfig
  snapshot.settingsMtimeMs = readMtimeSync(settingsFile)
  lastScrubPrimeByCwd.clear()
  await syncFileProtectionHooks(settingsFile, nextConfig.softScrubEnabled)
  return refreshAgentSecretShieldRuntime(orcaVaultDirs)
}

export const setAgentSecretShieldEnabled = (
  enabled: boolean,
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> => updateAgentSecretShieldConfig({ enabled }, orcaVaultDirs)

export function wrapLaunchWithAgentSecretShield<
  T extends { command: string; args: string[]; cwd?: string }
>(launch: T, options: { osSandbox?: boolean } = {}): T {
  const osSandboxEnabled = options.osSandbox !== false
  syncAgentSecretShieldRuntimeSync({ probeBackend: osSandboxEnabled })
  if (snapshot.config.softScrubEnabled && launch.cwd) {
    void primeSoftScrubSecretsForWorkspace(launch.cwd)
  }
  if (!osSandboxEnabled || !snapshot.config.enabled || snapshot.backend === 'none') {
    return launch
  }
  const liveHomeEntries = collectSensitiveCredentialEntriesSync({
    orcaVaultDirs: effectiveVaultDirs(),
    disabledHomeSubpaths: snapshot.config.disabledHomeSubpaths,
    extraHomeSubpaths: snapshot.customHomeSubpaths
  })
  snapshot.hiddenEntries = liveHomeEntries
  const workspaceHard = launch.cwd
    ? scanWorkspaceProtectedFilesSync(launch.cwd, snapshot.config.fileRules).hardEntries
    : []
  const allEntries = [...liveHomeEntries, ...workspaceHard]
  if (allEntries.length === 0) {
    return launch
  }
  const fullCommand = [launch.command, ...launch.args]
  const wrapped =
    snapshot.backend === 'bubblewrap'
      ? buildBubblewrapSandboxCommand(fullCommand, allEntries, {
          isolatePid: snapshot.config.isolatePid
        })
      : snapshot.backend === 'seatbelt'
        ? buildSeatbeltSandboxCommand(
            fullCommand,
            allEntries.map((e) => e.path)
          )
        : null
  return wrapped ? { ...launch, command: wrapped.program, args: wrapped.args } : launch
}
