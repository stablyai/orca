// A failed start's stand-in for the saved Command: a keyed hash this host alone can compute, so
// "Use default command" clears the Command only while it is still the one that failed, without the
// Command (its arguments can be private) or anything that reveals it travelling in the failure.
import { createHmac, randomBytes } from 'node:crypto'
import { link, readFile, rm, writeFile } from 'node:fs/promises'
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
let loading: Promise<void> | null = null

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

/** Loads this host's key once, off the event loop's critical path. Kept beside the settings that
 *  hold the Command itself, readable by its owner alone; where it can't be kept, it lasts this run,
 *  and a reset of an older failure then reads as already changed. */
export function loadAgentCommandFingerprintKey(): Promise<void> {
  loading ??= (async () => {
    try {
      const path = join(getCanonicalUserDataPath(), KEY_FILE)
      key = (await readKey(path)) ?? (await createKey(path))
    } catch {
      key = randomBytes(32)
    }
  })()
  return loading
}

async function readKey(path: string): Promise<Buffer | null> {
  try {
    const kept = (await readFile(path, 'utf8')).trim()
    return KEY_HEX.test(kept) ? Buffer.from(kept, 'hex') : null
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}

async function createKey(path: string): Promise<Buffer> {
  const fresh = randomBytes(32)
  const staging = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.staging`
  try {
    await writeFile(staging, fresh.toString('hex'), { mode: 0o600 })
    // Written whole, then linked in: the first process to link wins and every other reads it.
    await link(staging, path)
    return fresh
  } catch (error) {
    const winner = await readKey(path)
    if (!winner) {
      throw error
    }
    return winner
  } finally {
    await rm(staging, { force: true }).catch(() => undefined)
  }
}

/** The fingerprint of a saved Command as Settings → Agents keeps it; undefined when none is set,
 *  or before this host's key has loaded (startup's agent probes load it first), so that failure's
 *  reset clears the Command as hosts without fingerprints do. */
export function agentCommandFingerprint(command: string | undefined): string | undefined {
  const saved = command?.trim()
  if (!saved) {
    return undefined
  }
  if (!key) {
    void loadAgentCommandFingerprintKey()
    return undefined
  }
  return createHmac('sha256', key).update(saved).digest('base64url').slice(0, 22)
}

/** Before a host compares a reset's fingerprint, so the key it compares with has loaded. */
export async function agentCommandFingerprintReady(
  mutation: AgentLaunchSettingsMutation
): Promise<void> {
  if (mutation.type === 'command' && mutation.expectedFingerprint !== undefined) {
    await loadAgentCommandFingerprintKey()
  }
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
