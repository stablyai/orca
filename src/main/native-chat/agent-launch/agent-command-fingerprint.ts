// A failed start's stand-in for the saved Command: a keyed hash this host alone can compute, so
// "Use default command" clears the Command only while it is still the one that failed, without the
// Command (its arguments can be private) or anything that reveals it travelling in the failure.
import { createHmac, randomBytes } from 'node:crypto'
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import {
  agentLaunchSettingsMutationUpdates,
  type AgentLaunchSettingsMutation,
  type AgentLaunchSettingsSource
} from '../../../shared/agent-launch/choices/agent-launch-settings'

const KEY_FILE = 'agent-command-fingerprint.key'
const KEY_HEX = /^[0-9a-f]{64}$/

let key: Buffer | null = null

/** Kept beside the settings that hold the Command itself, readable by its owner alone. Where it
 *  can't be kept, it lasts this run: an older failure's reset then reads as already changed. */
function fingerprintKey(): Buffer {
  if (key) {
    return key
  }
  try {
    const path = join(getCanonicalUserDataPath(), KEY_FILE)
    key = readKey(path) ?? createKey(path)
  } catch {
    key = randomBytes(32)
  }
  return key
}

function readKey(path: string): Buffer | null {
  try {
    const kept = readFileSync(path, 'utf8').trim()
    return KEY_HEX.test(kept) ? Buffer.from(kept, 'hex') : null
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

function createKey(path: string): Buffer {
  const fresh = randomBytes(32)
  const staging = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.staging`
  try {
    writeFileSync(staging, fresh.toString('hex'), { mode: 0o600 })
    // Written whole, then linked in: the first process to link wins and every other reads it.
    linkSync(staging, path)
    return fresh
  } catch (error) {
    const winner = readKey(path)
    if (!winner) {
      throw error
    }
    return winner
  } finally {
    rmSync(staging, { force: true })
  }
}

/** The fingerprint of a saved Command as Settings → Agents keeps it; undefined when none is set. */
export function agentCommandFingerprint(command: string | undefined): string | undefined {
  const saved = command?.trim()
  return saved
    ? createHmac('sha256', fingerprintKey()).update(saved).digest('base64url').slice(0, 22)
    : undefined
}

/** A host's launch settings write: a failed start's reset (`expectedFingerprint`) clears the
 *  Command only while its fingerprint still matches, else changes nothing. */
export function comparedAgentLaunchUpdates(
  settings: AgentLaunchSettingsSource,
  mutation: AgentLaunchSettingsMutation,
  platform: NodeJS.Platform = process.platform
): AgentLaunchSettingsSource {
  return mutation.type === 'command' &&
    mutation.expectedFingerprint !== undefined &&
    agentCommandFingerprint(settings.agentCmdOverrides?.[mutation.agent]) !==
      mutation.expectedFingerprint
    ? {}
    : agentLaunchSettingsMutationUpdates(settings, mutation, platform)
}

/** Tests only: forget the key so the next fingerprint loads it again. */
export function resetAgentCommandFingerprintKeyForTest(): void {
  key = null
}
