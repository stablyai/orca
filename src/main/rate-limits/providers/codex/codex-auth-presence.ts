import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { readCodexTopLevelString } from '../../../codex/configuration/toml/config-toml-top-level-string'
import {
  createAuthFilesystemOperation,
  type SharedAuthFilesystemOperation
} from '../auth-filesystem-operation'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getCodexHomePath, readCodexConfigText } from './codex-backend-auth'

const AUTH_PRESENCE_TIMEOUT_MS = 5_000
const authPresenceProbeByPath = new Map<string, SharedAuthFilesystemOperation<PathPresence>>()

type PathPresence = 'present' | 'absent' | 'unavailable'
/** `outside-file`: no auth.json, but the home's config lets Codex keep the login in the OS keyring. */
export type CodexAuthPresence = PathPresence | 'outside-file' | 'timeout'

type CodexAuthPresenceOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

function getAuthPresenceProbe(authPath: string): SharedAuthFilesystemOperation<PathPresence> {
  const existing = authPresenceProbeByPath.get(authPath)
  if (existing) {
    return existing
  }
  // Node cannot cancel issued UNC I/O; share the raw probe until settlement to prevent poll accumulation.
  const probe = createAuthFilesystemOperation(authPath, async () => {
    try {
      await access(authPath)
      return 'present'
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'absent' : 'unavailable'
    }
  })
  authPresenceProbeByPath.set(authPath, probe)
  const clearProbe = (): void => {
    if (authPresenceProbeByPath.get(authPath) === probe) {
      authPresenceProbeByPath.delete(authPath)
    }
  }
  void probe.result.then(clearProbe, clearProbe)
  return probe
}

async function configKeepsLoginOutsideFile(home: string, signal: AbortSignal): Promise<boolean> {
  try {
    const config = await readCodexConfigText(join(home, 'config.toml'), signal)
    const store = readCodexTopLevelString(config, 'cli_auth_credentials_store')
    return store === 'keyring' || store === 'auto'
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

// Avoid spawning background Codex for never-signed-in users; its auth.json or keyring setting gates usage probes.
export async function probeCodexAuthPresence(
  codexHomePath?: string | null,
  options: CodexAuthPresenceOptions = {}
): Promise<CodexAuthPresence> {
  const home = getCodexHomePath(codexHomePath)
  const authPath = join(home, 'auth.json')
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? AUTH_PRESENCE_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal
  try {
    // UNC stat can block while WSL wakes/reconnects; async bounded waits keep other accounts refreshing.
    const authPresence = await getAuthPresenceProbe(authPath).wait(signal)
    if (authPresence !== 'absent') {
      return authPresence
    }
    // Missing UNC auth can mean a down distro; only an accessible home proves signed-out.
    if (parseWslUncPath(home) && (await getAuthPresenceProbe(home).wait(signal)) !== 'present') {
      return 'unavailable'
    }
    return (await configKeepsLoginOutsideFile(home, signal)) ? 'outside-file' : 'absent'
  } catch {
    return timeoutSignal.aborted && !options.signal?.aborted ? 'timeout' : 'unavailable'
  }
}
