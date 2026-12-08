/** Runtime state for Hybrid Agent File Protection & OS-level Agent Secret Shield. */
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as sandbox from '../../shared/agent-secrets/agent-secret-sandbox'
import * as fileRules from '../../shared/agent-secrets/file-protection-rules'
import * as toolGuard from '../../shared/agent-secrets/file-protection-tool-guard'
import { rememberKnownSecretValue } from '../../shared/observability/known-secret-values'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { writePrivateSecretStoreFile } from '../credentials/project-secrets/project-secret-sealing'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { syncFileProtectionHooks } from './file-protection-hook-installer'

const SHIELD_SETTINGS_FILE = path.join('cli-vault', 'shield-settings.json')
const SHIELD_RUNTIME_PATHS_FILE = path.join('cli-vault', 'shield-runtime-paths.json')
const MAX_SCRUB_FILE_BYTES = 256 * 1024
const SCRUB_PRIME_TTL_MS = 30_000

const snapshot = {
  config: fileRules.createDefaultAgentSecretShieldConfig(),
  backend: 'none' as sandbox.AgentSecretSandboxBackend,
  hiddenEntries: [] as sandbox.SandboxHiddenEntry[],
  orcaVaultDirs: [] as string[],
  customHomeSubpaths: [] as string[],
  settingsMtimeMs: null as number | null,
  runtimePathsMtimeMs: null as number | null,
  lastPersistedRuntimePathsJson: null as string | null,
  initialized: false
}

const lastScrubPrimeByCwd = new Map<string, number>()
let refreshGeneration = 0
let configUpdateQueue: Promise<unknown> = Promise.resolve()
let hookSyncQueue: Promise<unknown> = Promise.resolve()

const enqueueHookSync = (settingsFile: string): Promise<void> => {
  const run = hookSyncQueue.then(() =>
    syncFileProtectionHooks(settingsFile, snapshot.config.softScrubEnabled)
  )
  hookSyncQueue = run.catch(() => undefined)
  return run
}

function shieldFilePath(relativePath: string): string | null {
  try {
    return path.join(getProfileUserDataPath(), relativePath)
  } catch {
    const envPath = process.env.ORCA_USER_DATA_PATH?.trim()
    return envPath ? path.join(path.resolve(envPath), relativePath) : null
  }
}

function effectiveVaultDirs(explicitDirs: readonly string[] = []): string[] {
  if (explicitDirs.length > 0 || snapshot.orcaVaultDirs.length > 0) {
    return explicitDirs.length > 0 ? [...explicitDirs] : snapshot.orcaVaultDirs
  }
  const [cliDir, apiDir] = [shieldFilePath('cli-vault'), shieldFilePath('api-keys')]
  return cliDir && apiDir ? [cliDir, apiDir] : []
}

function normalizeCustomSubpaths(values: readonly unknown[]): string[] {
  const out = new Set<string>()
  for (const v of values) {
    if (typeof v === 'string' && sandbox.isSafeRelativeHomeSubpath(v.trim())) {
      out.add(v.trim())
    }
  }
  return [...out].sort()
}

function readRuntimePathsFromDiskSync(): void {
  const filePath = shieldFilePath(SHIELD_RUNTIME_PATHS_FILE)
  const mtimeMs = filePath ? readMtimeSync(filePath) : null
  if (!filePath || mtimeMs === null || snapshot.runtimePathsMtimeMs === mtimeMs) {
    return
  }
  try {
    const raw = fsSync.readFileSync(filePath, 'utf8')
    const rec = JSON.parse(raw) as Record<string, unknown> | null
    if (rec && typeof rec === 'object') {
      if (Array.isArray(rec.orcaVaultDirs)) {
        snapshot.orcaVaultDirs = rec.orcaVaultDirs.filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0
        )
      }
      if (Array.isArray(rec.customHomeSubpaths)) {
        snapshot.customHomeSubpaths = normalizeCustomSubpaths(rec.customHomeSubpaths)
      }
    }
    snapshot.runtimePathsMtimeMs = mtimeMs
    snapshot.lastPersistedRuntimePathsJson = raw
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
        snapshot.config = fileRules.normalizeAgentSecretShieldConfig(
          JSON.parse(fsSync.readFileSync(filePath, 'utf8'))
        )
        snapshot.settingsMtimeMs = st.mtimeMs
        snapshot.initialized = true
      }
    } catch (error) {
      const isMissing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
      if (!snapshot.initialized || (isMissing && snapshot.settingsMtimeMs !== null)) {
        snapshot.config = fileRules.createDefaultAgentSecretShieldConfig()
        snapshot.settingsMtimeMs = isMissing ? null : snapshot.settingsMtimeMs
        snapshot.initialized = true
      }
    }
  }
  readRuntimePathsFromDiskSync()
  if (options.probeBackend && snapshot.config.enabled && snapshot.backend === 'none') {
    snapshot.backend = sandbox.probeAgentSecretSandboxBackendSync()
  }
}

const readMtimeSync = (filePath: string): number | null => {
  try {
    return fsSync.statSync(filePath, { throwIfNoEntry: false })?.mtimeMs ?? null
  } catch {
    return null
  }
}

let customHomeSubpathsProvider: (() => Promise<string[]>) | null = null
export const setShieldCustomHomeSubpathsProvider = (p: (() => Promise<string[]>) | null): void => {
  customHomeSubpathsProvider = p
}

async function collectRegisteredCustomHomeSubpaths(): Promise<string[]> {
  if (!customHomeSubpathsProvider) {
    return snapshot.customHomeSubpaths
  }
  try {
    return normalizeCustomSubpaths(await customHomeSubpathsProvider())
  } catch {
    return snapshot.customHomeSubpaths
  }
}

async function persistRuntimePathsBestEffort(
  orcaVaultDirs: readonly string[],
  customHomeSubpaths: readonly string[],
  generation: number
): Promise<void> {
  const filePath = shieldFilePath(SHIELD_RUNTIME_PATHS_FILE)
  if (!filePath) {
    return
  }
  const serialized = JSON.stringify({ orcaVaultDirs, customHomeSubpaths }, null, 2)
  try {
    await inCredentialFileOrder(filePath, async () => {
      const unchanged = serialized === snapshot.lastPersistedRuntimePathsJson
      if (generation !== refreshGeneration || unchanged) {
        return
      }
      await writePrivateSecretStoreFile(filePath, serialized)
      snapshot.lastPersistedRuntimePathsJson = serialized
      snapshot.runtimePathsMtimeMs = readMtimeSync(filePath)
    })
  } catch {
    // Best-effort cross-process cache; never fail status checks.
  }
}

export function getAgentSecretShieldConfigSnapshot(): fileRules.AgentSecretShieldConfig {
  if (!snapshot.initialized) {
    syncAgentSecretShieldRuntimeSync()
  }
  return snapshot.config
}

export const isSoftFileProtectionActive = (): boolean => {
  const { softScrubEnabled, fileRules: rules } = getAgentSecretShieldConfigSnapshot()
  return softScrubEnabled && rules.some((r) => r.enabled && r.mode !== 'allow')
}

export const evaluateAgentToolFileProtection = (
  toolName: string,
  input: unknown
): toolGuard.ToolFileProtectionDecision => {
  const cfg = getAgentSecretShieldConfigSnapshot()
  return cfg.softScrubEnabled
    ? toolGuard.evaluateAgentToolFileAccess(toolName, input, cfg.fileRules)
    : { allowed: true }
}

export async function primeSoftScrubSecretsForWorkspace(cwd: string | undefined): Promise<void> {
  const cfg = snapshot.config
  if (!cwd || !cfg.softScrubEnabled) {
    return
  }
  const normalizedCwd = path.resolve(cwd)
  const now = Date.now()
  if (now - (lastScrubPrimeByCwd.get(normalizedCwd) ?? -Infinity) < SCRUB_PRIME_TTL_MS) {
    return
  }
  lastScrubPrimeByCwd.set(normalizedCwd, now)
  const { softScrubFiles } = sandbox.scanWorkspaceProtectedFilesSync(normalizedCwd, cfg.fileRules)
  await Promise.all(
    softScrubFiles.map(async (filePath) => {
      try {
        const st = await fs.stat(filePath)
        if (st.isFile() && st.size > 0 && st.size <= MAX_SCRUB_FILE_BYTES) {
          const vals = fileRules.extractDotenvSecretValues(await fs.readFile(filePath, 'utf8'))
          vals.forEach(rememberKnownSecretValue)
        }
      } catch {
        // Ignore unreadable or transient files.
      }
    })
  )
}

export async function refreshAgentSecretShieldRuntime(
  orcaVaultDirs: readonly string[] = [],
  options: { skipHookSync?: boolean } = {}
): Promise<sandbox.AgentSecretSandboxStatus> {
  const generation = ++refreshGeneration
  syncAgentSecretShieldRuntimeSync()
  const settingsFile = shieldFilePath(SHIELD_SETTINGS_FILE)
  if (settingsFile && !options.skipHookSync) {
    void enqueueHookSync(settingsFile)
  }
  const resolvedVaultDirs = effectiveVaultDirs(orcaVaultDirs)
  const customHomeSubpaths = await collectRegisteredCustomHomeSubpaths()
  if (generation === refreshGeneration) {
    snapshot.orcaVaultDirs = resolvedVaultDirs
    snapshot.customHomeSubpaths = customHomeSubpaths
    void persistRuntimePathsBestEffort(resolvedVaultDirs, customHomeSubpaths, generation)
  }
  const cfg = snapshot.config
  const [status, entries] = await Promise.all([
    sandbox.probeAgentSecretSandbox(resolvedVaultDirs, cfg, customHomeSubpaths),
    sandbox.collectSensitiveCredentialEntries({
      orcaVaultDirs: resolvedVaultDirs,
      disabledHomeSubpaths: cfg.disabledHomeSubpaths,
      extraHomeSubpaths: customHomeSubpaths
    })
  ])
  if (generation === refreshGeneration) {
    snapshot.backend = status.available ? status.backend : 'none'
    snapshot.hiddenEntries = entries
  }
  return {
    ...status,
    enabled: status.available && snapshot.config.enabled,
    config: snapshot.config
  }
}

export function updateAgentSecretShieldConfig(
  patch: Partial<fileRules.AgentSecretShieldConfig>,
  orcaVaultDirs: readonly string[] = []
): Promise<sandbox.AgentSecretSandboxStatus> {
  const run = configUpdateQueue.then(async () => {
    syncAgentSecretShieldRuntimeSync()
    const settingsFile = shieldFilePath(SHIELD_SETTINGS_FILE)
    if (!settingsFile) {
      throw new Error('Unable to resolve Orca userData directory for Secret Shield settings.')
    }
    const nextConfig = fileRules.normalizeAgentSecretShieldConfig({ ...snapshot.config, ...patch })
    await writePrivateSecretStoreFile(
      settingsFile,
      JSON.stringify({ version: 2, ...nextConfig }, null, 2)
    )
    snapshot.config = nextConfig
    snapshot.settingsMtimeMs = readMtimeSync(settingsFile)
    lastScrubPrimeByCwd.clear()
    await enqueueHookSync(settingsFile)
    return refreshAgentSecretShieldRuntime(orcaVaultDirs, { skipHookSync: true })
  })
  configUpdateQueue = run.catch(() => undefined)
  return run
}

export const setAgentSecretShieldEnabled = (
  enabled: boolean,
  orcaVaultDirs: readonly string[] = []
): Promise<sandbox.AgentSecretSandboxStatus> =>
  updateAgentSecretShieldConfig({ enabled }, orcaVaultDirs)

export function wrapLaunchWithAgentSecretShield<
  T extends { command: string; args: string[]; cwd?: string }
>(launch: T, options: { osSandbox?: boolean } = {}): T {
  const osSandboxEnabled = options.osSandbox !== false
  syncAgentSecretShieldRuntimeSync({ probeBackend: osSandboxEnabled })
  if (snapshot.config.softScrubEnabled && launch.cwd) {
    void primeSoftScrubSecretsForWorkspace(launch.cwd)
  }
  const cfg = snapshot.config
  if (!osSandboxEnabled || !cfg.enabled || snapshot.backend === 'none') {
    return launch
  }
  const liveHomeEntries = sandbox.collectSensitiveCredentialEntriesSync({
    orcaVaultDirs: effectiveVaultDirs(),
    disabledHomeSubpaths: cfg.disabledHomeSubpaths,
    extraHomeSubpaths: snapshot.customHomeSubpaths
  })
  snapshot.hiddenEntries = liveHomeEntries
  const hardEntries = launch.cwd
    ? sandbox.scanWorkspaceProtectedFilesSync(launch.cwd, cfg.fileRules).hardEntries
    : []
  const allEntries = [...liveHomeEntries, ...hardEntries]
  if (allEntries.length === 0) {
    return launch
  }
  const fullCmd = [launch.command, ...launch.args]
  const wrapped =
    snapshot.backend === 'bubblewrap'
      ? sandbox.buildBubblewrapSandboxCommand(fullCmd, allEntries, { isolatePid: cfg.isolatePid })
      : sandbox.buildSeatbeltSandboxCommand(
          fullCmd,
          allEntries.map((e) => e.path)
        )
  return { ...launch, command: wrapped.program, args: wrapped.args }
}
