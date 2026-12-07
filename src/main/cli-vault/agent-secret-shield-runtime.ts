/**
 * Runtime state for automatic OS-level Agent Secret Shield (`bwrap` / `sandbox-exec`).
 * Settings persist asynchronously to `<userData>/cli-vault/shield-settings.json` while an
 * in-memory snapshot allows synchronous wrapping inside `createProviderSpawnSpec`.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  buildBubblewrapSandboxCommand,
  buildSeatbeltSandboxCommand,
  collectSensitiveCredentialEntries,
  probeAgentSecretSandbox,
  type AgentSecretSandboxBackend,
  type AgentSecretSandboxStatus,
  type SandboxHiddenEntry
} from '../../shared/agent-secrets/agent-secret-sandbox'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { writePrivateSecretStoreFile } from '../credentials/project-secrets/project-secret-sealing'

const SHIELD_SETTINGS_FILE = path.join('cli-vault', 'shield-settings.json')

type RuntimeShieldSnapshot = {
  enabled: boolean
  backend: AgentSecretSandboxBackend
  hiddenEntries: SandboxHiddenEntry[]
  initialized: boolean
}

const snapshot: RuntimeShieldSnapshot = {
  enabled: false,
  backend: 'none',
  hiddenEntries: [],
  initialized: false
}

function settingsFilePath(): string {
  return path.join(getProfileUserDataPath(), SHIELD_SETTINGS_FILE)
}

async function readSavedEnabled(): Promise<boolean> {
  try {
    const raw = await fs.readFile(settingsFilePath(), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && 'enabled' in parsed) {
      return (parsed as { enabled?: unknown }).enabled === true
    }
  } catch {
    // Missing or unreadable file defaults to disabled.
  }
  return false
}

export async function refreshAgentSecretShieldRuntime(
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  if (!snapshot.initialized) {
    snapshot.enabled = await readSavedEnabled()
    snapshot.initialized = true
  }
  const [status, entries] = await Promise.all([
    probeAgentSecretSandbox(orcaVaultDirs),
    collectSensitiveCredentialEntries({ orcaVaultDirs })
  ])
  snapshot.backend = status.available ? status.backend : 'none'
  snapshot.hiddenEntries = entries
  return {
    ...status,
    enabled: status.available ? snapshot.enabled : false
  }
}

export async function setAgentSecretShieldEnabled(
  enabled: boolean,
  orcaVaultDirs: readonly string[] = []
): Promise<AgentSecretSandboxStatus> {
  snapshot.enabled = enabled
  snapshot.initialized = true
  try {
    await writePrivateSecretStoreFile(
      settingsFilePath(),
      JSON.stringify({ version: 1, enabled }, null, 2)
    )
  } catch {
    // Keep in-memory state even if disk write fails in a read-only environment.
  }
  return refreshAgentSecretShieldRuntime(orcaVaultDirs)
}

/**
 * Synchronous wrapper for `createProviderSpawnSpec`. Zero-overhead no-op unless the user enabled
 * Agent Secret Shield and the OS sandbox backend is available.
 */
export function wrapLaunchWithAgentSecretShield<T extends { command: string; args: string[] }>(
  launch: T
): T {
  if (!snapshot.enabled || snapshot.backend === 'none' || snapshot.hiddenEntries.length === 0) {
    return launch
  }
  const fullCommand = [launch.command, ...launch.args]
  if (snapshot.backend === 'bubblewrap') {
    const wrapped = buildBubblewrapSandboxCommand(fullCommand, snapshot.hiddenEntries)
    return { ...launch, command: wrapped.program, args: wrapped.args }
  }
  if (snapshot.backend === 'seatbelt') {
    const wrapped = buildSeatbeltSandboxCommand(
      fullCommand,
      snapshot.hiddenEntries.map((entry) => entry.path)
    )
    return { ...launch, command: wrapped.program, args: wrapped.args }
  }
  return launch
}
