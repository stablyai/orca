/**
 * Runtime state for Hybrid Agent File Protection & OS-level Agent Secret Shield:
 * - Mode 1 (`soft-scrub`): blocks direct AI tool access via PreToolUse hooks and primes Orca's
 *   output scrubber (`rememberKnownSecretValue`) with values from protected `.env` files so apps
 *   and tests keep working normally.
 * - Mode 2 (`hard`): surgically hides selected `$HOME` credential paths and `hard`-matched
 *   workspace files via `bwrap` (Linux, optional PID isolation) or `sandbox-exec` (macOS).
 *
 * Settings persist to `<userData>/cli-vault/shield-settings.json` while an in-memory snapshot
 * allows synchronous wrapping inside `createProviderSpawnSpec`.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  buildBubblewrapSandboxCommand,
  buildSeatbeltSandboxCommand,
  collectSensitiveCredentialEntries,
  probeAgentSecretSandbox,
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
import { syncFileProtectionHooks } from './file-protection-hook-installer'

const SHIELD_SETTINGS_FILE = path.join('cli-vault', 'shield-settings.json')
const MAX_SCRUB_FILE_BYTES = 256 * 1024
const SCRUB_PRIME_TTL_MS = 30_000

type RuntimeShieldSnapshot = {
  config: AgentSecretShieldConfig
  backend: AgentSecretSandboxBackend
  hiddenEntries: SandboxHiddenEntry[]
  initialized: boolean
}

const snapshot: RuntimeShieldSnapshot = {
  config: createDefaultAgentSecretShieldConfig(),
  backend: 'none',
  hiddenEntries: [],
  initialized: false
}

const lastScrubPrimeByCwd = new Map<string, number>()

function settingsFilePath(): string {
  return path.join(getProfileUserDataPath(), SHIELD_SETTINGS_FILE)
}

async function readSavedConfig(): Promise<AgentSecretShieldConfig> {
  try {
    const raw = await fs.readFile(settingsFilePath(), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return normalizeAgentSecretShieldConfig(parsed)
  } catch {
    return createDefaultAgentSecretShieldConfig()
  }
}

export function getAgentSecretShieldConfigSnapshot(): AgentSecretShieldConfig {
  return snapshot.config
}

export function isSoftFileProtectionActive(): boolean {
  return (
    snapshot.config.softScrubEnabled &&
    snapshot.config.fileRules.some((rule) => rule.enabled && rule.mode !== 'allow')
  )
}

export function evaluateAgentToolFileProtection(
  toolName: string,
  input: unknown
): ToolFileProtectionDecision {
  if (!snapshot.config.softScrubEnabled) {
    return { allowed: true }
  }
  return evaluateAgentToolFileAccess(toolName, input, snapshot.config.fileRules)
}

/**
 * Reads `soft-scrub` files in `cwd` in the main process and registers their secret-like values
 * with `rememberKnownSecretValue` so stdout/stderr/transcript redaction masks accidental leaks.
 */
export async function primeSoftScrubSecretsForWorkspace(cwd: string | undefined): Promise<void> {
  if (!cwd || !snapshot.config.softScrubEnabled) {
    return
  }
  const normalizedCwd = path.resolve(cwd)
  const now = Date.now()
  const last = lastScrubPrimeByCwd.get(normalizedCwd)
  if (last !== undefined && now - last < SCRUB_PRIME_TTL_MS) {
    return
  }
  lastScrubPrimeByCwd.set(normalizedCwd, now)

  try {
    const { softScrubFiles } = scanWorkspaceProtectedFilesSync(
      normalizedCwd,
      snapshot.config.fileRules
    )
    await Promise.all(
      softScrubFiles.map(async (filePath) => {
        try {
          const st = await fs.stat(filePath)
          if (!st.isFile() || st.size === 0 || st.size > MAX_SCRUB_FILE_BYTES) {
            return
          }
          const content = await fs.readFile(filePath, 'utf8')
          for (const val of extractDotenvSecretValues(content)) {
            rememberKnownSecretValue(val)
          }
        } catch {
          // Ignore unreadable or transient files.
        }
      })
    )
  } catch {
    // Never fail agent launch on scrub priming.
  }
}

export async function refreshAgentSecretShieldRuntime(
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  if (!snapshot.initialized) {
    snapshot.config = await readSavedConfig()
    snapshot.initialized = true
  }
  void syncFileProtectionHooks(settingsFilePath(), snapshot.config.softScrubEnabled)
  const [status, entries] = await Promise.all([
    probeAgentSecretSandbox(orcaVaultDirs, snapshot.config),
    collectSensitiveCredentialEntries({
      orcaVaultDirs,
      disabledHomeSubpaths: snapshot.config.disabledHomeSubpaths
    })
  ])
  snapshot.backend = status.available ? status.backend : 'none'
  snapshot.hiddenEntries = entries
  return {
    ...status,
    enabled: status.available ? snapshot.config.enabled : false,
    config: snapshot.config
  }
}

export async function updateAgentSecretShieldConfig(
  patch: Partial<AgentSecretShieldConfig>,
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  if (!snapshot.initialized) {
    snapshot.config = await readSavedConfig()
    snapshot.initialized = true
  }
  void syncFileProtectionHooks(settingsFilePath(), snapshot.config.softScrubEnabled)
  snapshot.config = normalizeAgentSecretShieldConfig({
    ...snapshot.config,
    ...patch
  })
  lastScrubPrimeByCwd.clear()
  try {
    await writePrivateSecretStoreFile(
      settingsFilePath(),
      JSON.stringify({ version: 2, ...snapshot.config }, null, 2)
    )
  } catch {
    // Keep in-memory state even if disk write fails in a read-only environment.
  }
  await syncFileProtectionHooks(settingsFilePath(), snapshot.config.softScrubEnabled)
  return refreshAgentSecretShieldRuntime(orcaVaultDirs)
}

export async function setAgentSecretShieldEnabled(
  enabled: boolean,
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  return updateAgentSecretShieldConfig({ enabled }, orcaVaultDirs)
}

/**
 * Synchronous wrapper for `createProviderSpawnSpec`.
 * Always primes `soft-scrub` values in the background when enabled, and applies surgical OS
 * sandboxing (`bwrap` / `sandbox-exec`) only when Hard mode is enabled and targets exist.
 */
export function wrapLaunchWithAgentSecretShield<
  T extends { command: string; args: string[]; cwd?: string }
>(launch: T, options: { osSandbox?: boolean } = {}): T {
  if (snapshot.config.softScrubEnabled && launch.cwd) {
    void primeSoftScrubSecretsForWorkspace(launch.cwd)
  }
  if (options.osSandbox === false || !snapshot.config.enabled || snapshot.backend === 'none') {
    return launch
  }
  const workspaceHard = launch.cwd
    ? scanWorkspaceProtectedFilesSync(launch.cwd, snapshot.config.fileRules).hardEntries
    : []
  const allEntries: SandboxHiddenEntry[] = [...snapshot.hiddenEntries, ...workspaceHard]
  if (allEntries.length === 0) {
    return launch
  }
  const fullCommand = [launch.command, ...launch.args]
  if (snapshot.backend === 'bubblewrap') {
    const wrapped = buildBubblewrapSandboxCommand(fullCommand, allEntries, {
      isolatePid: snapshot.config.isolatePid
    })
    return { ...launch, command: wrapped.program, args: wrapped.args }
  }
  if (snapshot.backend === 'seatbelt') {
    const wrapped = buildSeatbeltSandboxCommand(
      fullCommand,
      allEntries.map((entry) => entry.path)
    )
    return { ...launch, command: wrapped.program, args: wrapped.args }
  }
  return launch
}
