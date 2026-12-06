import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { codexCredentialStoreMayBypassAuthJson } from '../../../codex/configuration/settings/codex-credential-store-setting'
import {
  codexCredentialStoreHome,
  isCodexCredentialStoreSignedOutBackedOff,
  type CodexCredentialStoreHome
} from './codex-credential-store-signed-out-backoff'
import {
  createAuthFilesystemOperation,
  type SharedAuthFilesystemOperation
} from '../auth-filesystem-operation'

const AUTH_PRESENCE_TIMEOUT_MS = 5_000
type RawPathPresence = Exclude<CodexAuthPresence, 'credential-store'>
const authPresenceProbeByPath = new Map<string, SharedAuthFilesystemOperation<RawPathPresence>>()

/** `credential-store`: no auth.json, but config lets Codex keep the sign-in in the OS credential store. */
export type CodexAuthPresence =
  | 'present'
  | 'credential-store'
  | 'absent'
  | 'timeout'
  | 'unavailable'

export type CodexAuthPresenceProbe =
  | { presence: Exclude<CodexAuthPresence, 'credential-store'> }
  | { presence: 'credential-store'; credentialStore: CodexCredentialStoreHome }

type CodexAuthPresenceOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function getAuthPresenceProbe(authPath: string): SharedAuthFilesystemOperation<RawPathPresence> {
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
      return isMissingPathError(error) ? 'absent' : 'unavailable'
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

/** Why usage cannot be read; null when Codex may hold a sign-in to ask about. */
export function codexAuthPresenceRefusal(
  presence: CodexAuthPresence
): { error: string; status: 'error' | 'unavailable' } | null {
  switch (presence) {
    case 'present':
    case 'credential-store':
      return null
    case 'absent':
      return { error: 'Codex not signed in', status: 'unavailable' }
    case 'timeout':
      return { error: 'Timed out while checking Codex sign-in status', status: 'error' }
    case 'unavailable':
      return { error: 'Codex sign-in status is unavailable', status: 'error' }
  }
}

// Avoid spawning background Codex for never-signed-in users; its auth.json gates usage probes.
export async function probeCodexAuthPresence(
  codexHomePath?: string | null,
  options: CodexAuthPresenceOptions = {}
): Promise<CodexAuthPresenceProbe> {
  const home = codexHomePath ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')
  const authPath = join(home, 'auth.json')
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? AUTH_PRESENCE_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal
  try {
    // UNC stat can block while WSL wakes/reconnects; async bounded waits keep other accounts refreshing.
    const authPresence = await getAuthPresenceProbe(authPath).wait(signal)
    if (authPresence !== 'absent') {
      return { presence: authPresence }
    }
    if (parseWslUncPath(home)) {
      // Missing UNC auth can mean a down distro; only an accessible home proves signed-out.
      const homePresence = await getAuthPresenceProbe(home).wait(signal)
      if (homePresence !== 'present') {
        return { presence: 'unavailable' }
      }
    }
    // Only Codex can read a keyring sign-in; Orca never reads the OS credential store itself.
    const credentialStore = await readCredentialStoreHome(home, signal)
    return credentialStore && !isCodexCredentialStoreSignedOutBackedOff(credentialStore)
      ? { presence: 'credential-store', credentialStore }
      : { presence: 'absent' }
  } catch {
    return {
      presence: timeoutSignal.aborted && !options.signal?.aborted ? 'timeout' : 'unavailable'
    }
  }
}

async function readCredentialStoreHome(
  home: string,
  signal: AbortSignal
): Promise<CodexCredentialStoreHome | null> {
  try {
    const config = await readFile(join(home, 'config.toml'), { encoding: 'utf-8', signal })
    return codexCredentialStoreMayBypassAuthJson(config)
      ? codexCredentialStoreHome(home, config)
      : null
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    return null
  }
}
