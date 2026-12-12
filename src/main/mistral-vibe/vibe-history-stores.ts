import { isVibeRootSessionId } from '../../shared/agent-session/lifecycle/resume/vibe-resume-locator'
import type { AgentProviderSessionMetadata } from '../../shared/agent-session/lifecycle/agent-session-resume'
import { isVibeSourceFileError } from './vibe-stored-session-error'
import { admitTranscriptPath } from '../native-chat/transcript-discovery/transcript-path-admission'
import { basename, dirname, join } from 'node:path'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID,
  VIBE_RESUME_FILE_ENV
} from '../../shared/agent-launch/environment/managed-data-account-resume'
import { vibeHistoryHomes } from './vibe-transcript'
import { readVibeSessionLogging } from './vibe-session-paths'
import { isVibeLegacyMetaPath, vibeLegacyFolderPrefix } from './vibe-legacy-session'
import { VibeTerminalStartupRefusal } from './vibe-worktree-startup'
import { getManagedDataAccountService } from '../managed-data-accounts/service'

async function vibeAccountStores(home: string, cwds?: readonly string[]) {
  const { saveDir, prefix } = await readVibeSessionLogging(home)
  return [...new Set((cwds?.length ? cwds : [home]).map(saveDir))].map((legacyRootDir) => ({
    home,
    rootDir: join(legacyRootDir, 'unified'),
    legacyRootDir,
    prefix
  }))
}

export async function resolveVibeHistoryStores(cwds?: readonly string[]) {
  const stores = await Promise.allSettled(
    vibeHistoryHomes().map((home) => vibeAccountStores(home, cwds))
  )
  return stores.flatMap((store) => (store.status === 'fulfilled' ? store.value : []))
}

async function findVibeStoreOwner(id: string, filePath: string | undefined, cwd?: string) {
  const name = filePath ? basename(filePath) : 'CURRENT'
  const { readVibeStoredIdentity } = await import('./vibe-stored-projection')
  const cwds = cwd ? [cwd] : undefined
  const stores = filePath
    ? await resolveVibeHistoryStores(cwds)
    : (await Promise.all(vibeHistoryHomes().map((home) => vibeAccountStores(home, cwds)))).flat()
  const owners = (
    await Promise.all(
      stores.map(async ({ home, rootDir }) => {
        const candidate = filePath ?? join(rootDir, id, name)
        const admitted = await admitTranscriptPath(rootDir, candidate)
        if (admitted?.relativePath !== join(id, name)) {
          return null
        }
        try {
          const saved = await readVibeStoredIdentity(admitted.path)
          return saved.sessionId === id
            ? { home, transcriptPath: admitted.path, cwd: saved.cwd }
            : null
        } catch (error) {
          // Only a missing session is evidence that this account can be skipped.
          if (
            !filePath &&
            isVibeSourceFileError(error) &&
            error.code === 'ENOENT' &&
            error.path === dirname(admitted.path)
          ) {
            return null
          }
          throw error
        }
      })
    )
  ).filter((owner) => owner !== null)
  if (owners.length !== 1) {
    throw new VibeTerminalStartupRefusal(
      'Could not identify the account owning this Mistral Vibe session.'
    )
  }
  return owners[0]
}

/** A bare ID can name copies in different accounts. Resolve it only on the executing host. */
export async function resolveVibeTerminalSession(
  session: AgentProviderSessionMetadata,
  workspaceCwd: string
) {
  if (
    process.platform !== 'darwin' ||
    session.key !== 'session_id' ||
    !isVibeRootSessionId(session.id)
  ) {
    throw new VibeTerminalStartupRefusal(
      'Mistral Vibe terminal resume requires a full local session ID.'
    )
  }
  const owner = await findVibeStoreOwner(
    session.id,
    session.transcriptPath,
    session.cwd ?? workspaceCwd
  )
  if (!owner.cwd?.startsWith('/')) {
    throw new VibeTerminalStartupRefusal(
      'Mistral Vibe did not record the working directory for this session.'
    )
  }
  return { key: session.key, id: session.id, transcriptPath: owner.transcriptPath, cwd: owner.cwd }
}

/** A custom save_dir can place CURRENT anywhere, so resolve it against the host's own scanner roots. */
export async function resolveVibeHistoryResumeEnv(
  env: Record<string, string>,
  nativeHost: boolean,
  cwd?: string
): Promise<Record<string, string>> {
  const { [VIBE_RESUME_FILE_ENV]: filePath, ...launchEnv } = env
  if (!nativeHost) {
    return launchEnv
  }
  const owner = isVibeLegacyMetaPath(filePath)
    ? await findLegacyHistoryOwner(filePath, cwd)
    : await findVibeStoreOwner(basename(dirname(filePath)), filePath, cwd)
  const managed = getManagedDataAccountService().environmentForHome('mistral-vibe', owner.home)
  return {
    ...launchEnv,
    ...(!managed ? { VIBE_HOME: owner.home } : {}),
    [MANAGED_DATA_ACCOUNT_RESUME_ENV]: managed
      ? basename(dirname(managed.VIBE_HOME))
      : SYSTEM_DATA_ACCOUNT_RESUME_ID
  }
}

async function findLegacyHistoryOwner(filePath: string, cwd?: string) {
  const stores = await resolveVibeHistoryStores(cwd ? [cwd] : undefined)
  const directory = dirname(filePath)
  const expected = join(basename(directory), basename(filePath))
  const owners = await Promise.all(
    stores.map(async ({ home, legacyRootDir, prefix }) => {
      const admitted = await admitTranscriptPath(legacyRootDir, filePath)
      return admitted?.relativePath === expected && vibeLegacyFolderPrefix(directory) === prefix
        ? home
        : null
    })
  )
  const matches = owners.filter((home) => home !== null)
  if (matches.length !== 1) {
    throw new VibeTerminalStartupRefusal(
      'Could not identify the account owning this Mistral Vibe session.'
    )
  }
  return { home: matches[0] }
}
