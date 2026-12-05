// A failed start's stand-in for the saved Command: a keyed hash this host alone can compute, so
// "Use default command" clears the Command only while it is still the one that failed, without the
// Command (its arguments can be private) or anything that reveals it travelling in the failure.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { link, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import {
  agentLaunchSettingsMutationUpdates,
  type AgentLaunchSettingsMutation,
  type AgentLaunchSettingsSource
} from '../../../shared/agent-launch/choices/agent-launch-settings'
import { AGENT_COMMAND_FINGERPRINT_UNVERIFIABLE } from '../../../shared/agent-launch/contracts/agent-launch-runtime-capability'

const KEY_FILE = 'agent-command-fingerprint.key'
const KEY_HEX = /^[0-9a-f]{64}$/

type Key = { secret: Buffer; id: string }
let key: Key | null = null
let loading: Promise<void> | null = null

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

function keyOf(secret: Buffer): Key {
  return { secret, id: createHash('sha256').update(secret).digest('base64url').slice(0, 6) }
}

/** Loads this host's key once, off the event loop's critical path. Kept beside the settings that
 *  hold the Command itself, readable by its owner alone. A damaged file is replaced; where none can
 *  be kept, the key lasts this run and an older failure's reset is refused as unverifiable. */
export function loadAgentCommandFingerprintKey(): Promise<void> {
  loading ??= (async () => {
    try {
      const path = join(getCanonicalUserDataPath(), KEY_FILE)
      key = keyOf((await readKey(path)) ?? (await createKey(path)))
    } catch {
      key = keyOf(randomBytes(32))
    }
  })()
  return loading
}

/** The kept key; null when there is none, or it is damaged. */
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
    try {
      // Written whole, then linked in: the first process to link wins and every other reads it.
      await link(staging, path)
      return fresh
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) {
        throw error
      }
    }
    const winner = await readKey(path)
    if (winner) {
      return winner
    }
    // A damaged key can verify nothing: replace it whole, so later runs keep one key again.
    await rename(staging, path)
    return fresh
  } finally {
    await rm(staging, { force: true }).catch(() => undefined)
  }
}

/** The fingerprint of a saved Command as Settings → Agents keeps it, prefixed by the id of the key
 *  that made it. Undefined when none is set, or before the key has loaded (startup's agent probes
 *  load it first): that failure offers Settings instead of a reset. */
export function agentCommandFingerprint(command: string | undefined): string | undefined {
  const saved = command?.trim()
  if (!saved) {
    return undefined
  }
  if (!key) {
    void loadAgentCommandFingerprintKey()
    return undefined
  }
  const hmac = createHmac('sha256', key.secret).update(saved).digest('base64url').slice(0, 22)
  return `${key.id}.${hmac}`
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
 *  Command only while its fingerprint still matches, else changes nothing. One another key made is
 *  refused: whether the Command changed can't be known, so neither is claimed. */
export function comparedAgentLaunchUpdates(
  settings: AgentLaunchSettingsSource,
  mutation: AgentLaunchSettingsMutation,
  platform: NodeJS.Platform = process.platform
): AgentLaunchSettingsSource {
  if (mutation.type !== 'command' || mutation.expectedFingerprint === undefined) {
    return agentLaunchSettingsMutationUpdates(settings, mutation, platform)
  }
  if (!key || !mutation.expectedFingerprint.startsWith(`${key.id}.`)) {
    throw new Error(AGENT_COMMAND_FINGERPRINT_UNVERIFIABLE)
  }
  return agentCommandFingerprint(settings.agentCmdOverrides?.[mutation.agent]) ===
    mutation.expectedFingerprint
    ? agentLaunchSettingsMutationUpdates(settings, mutation, platform)
    : {}
}
