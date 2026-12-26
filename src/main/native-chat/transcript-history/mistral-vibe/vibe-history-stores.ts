import { isVibeRootSessionId } from '../../../../shared/agent-session/lifecycle/resume/vibe-resume-locator'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isVibeSourceFileError } from './vibe-stored-session-error'
import { admitTranscriptPath } from '../../transcript-discovery/transcript-path-admission'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID,
  VIBE_RESUME_FILE_ENV
} from '../../../../shared/agent-launch/environment/managed-data-account-resume'
import { vibeHistoryHomes } from './vibe-transcript'
import { readVibeSessionLogging } from './vibe-session-paths'
import {
  isVibeLegacyMetaPath,
  readVibeLegacyMeta,
  vibeLegacyFolderPrefix
} from './vibe-legacy-session'
import { VibeTerminalStartupRefusal } from '../../../managed-data-accounts/vibe-terminal-startup-refusal'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'

async function vibeAccountStores(
  home: string,
  cwds?: readonly string[],
  strict = false,
  signal?: AbortSignal
) {
  const logging = await readVibeSessionLogging(home, signal).catch((error: unknown) => {
    signal?.throwIfAborted()
    if (strict) {
      return null
    }
    throw error
  })
  // An unreadable config can hide a store holding the same ID, so a bare-ID lookup must not skip it.
  if (!logging || (strict && logging.status === 'rejected')) {
    throw new VibeTerminalStartupRefusal(`Could not read the Mistral Vibe config in ${home}.`)
  }
  const { saveDir, prefix } = logging
  // A relative save_dir follows the launch folder: keep the home's store beside each workspace's.
  return [...new Set([home, ...(cwds ?? [])].map(saveDir))].map((legacyRootDir) => ({
    home,
    rootDir: join(legacyRootDir, 'unified'),
    legacyRootDir,
    prefix
  }))
}

/** Discovery walks one spelling of a directory, so every spelling admits all of its prefixes. */
export async function vibeLegacyPrefixesByRoot(
  stores: readonly { legacyRootDir: string; prefix: string }[]
): Promise<Record<string, string[]>> {
  const real = await Promise.all(
    stores.map(({ legacyRootDir }) => realpath(legacyRootDir).catch(() => legacyRootDir))
  )
  const prefixes = new Map<string, Set<string>>()
  stores.forEach(({ prefix }, index) => {
    prefixes.set(real[index], (prefixes.get(real[index]) ?? new Set()).add(prefix))
  })
  return Object.fromEntries(
    stores.map(({ legacyRootDir }, index) => [
      legacyRootDir,
      [...(prefixes.get(real[index]) ?? [])]
    ])
  )
}

export async function resolveVibeHistoryStores(cwds?: readonly string[], signal?: AbortSignal) {
  const stores = await Promise.allSettled(
    vibeHistoryHomes().map((home) => vibeAccountStores(home, cwds, false, signal))
  )
  // A cancelled lookup is not an account without a store.
  signal?.throwIfAborted()
  return stores.flatMap((store) => (store.status === 'fulfilled' ? store.value : []))
}

async function findVibeStoreOwner(id: string, filePath: string | undefined, cwd?: string) {
  const name = filePath ? basename(filePath) : 'CURRENT'
  const { readVibeStoredIdentity } = await import('./vibe-stored-projection')
  const cwds = cwd ? [cwd] : undefined
  const stores = filePath
    ? await resolveVibeHistoryStores(cwds)
    : (
        await Promise.all(vibeHistoryHomes().map((home) => vibeAccountStores(home, cwds, true)))
      ).flat()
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
  // Lexical spellings of one account's store admit the same canonical file: one owner, not two.
  const distinct = new Map(owners.map((owner) => [`${owner.home}\0${owner.transcriptPath}`, owner]))
  if (distinct.size !== 1) {
    throw new VibeTerminalStartupRefusal(
      'Could not identify the account owning this Mistral Vibe session.'
    )
  }
  return [...distinct.values()][0]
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
  const account = await resolveVibeHistoryAccount(filePath, cwd)
  return {
    ...launchEnv,
    ...(account.id === SYSTEM_DATA_ACCOUNT_RESUME_ID ? { VIBE_HOME: account.home } : {}),
    [MANAGED_DATA_ACCOUNT_RESUME_ENV]: account.id
  }
}

/** Return only a store locator. Credentials never cross the history/copy boundary. */
async function resolveVibeHistoryAccount(filePath: string, cwd?: string) {
  const owner = isVibeLegacyMetaPath(filePath)
    ? await findLegacyHistoryOwner(filePath, cwd)
    : await findVibeStoreOwner(basename(dirname(filePath)), filePath, cwd)
  const managed = getManagedDataAccountService().environmentForHome('mistral-vibe', owner.home)
  return {
    home: owner.home,
    id: managed ? basename(dirname(managed.VIBE_HOME)) : SYSTEM_DATA_ACCOUNT_RESUME_ID
  }
}

export async function prepareVibeCopyAccount(
  filePath: string,
  cwd: string | null,
  sessionId?: string
) {
  const account = await resolveVibeHistoryAccount(filePath, cwd ?? undefined)
  const directory = dirname(filePath)
  const storedId = isVibeLegacyMetaPath(filePath)
    ? (await readVibeLegacyMeta(directory)).sessionId
    : basename(directory)
  if (storedId !== sessionId) {
    throw new VibeTerminalStartupRefusal('The Vibe transcript belongs to a different session.')
  }
  return {
    useRealCodexHome: false,
    vibeCopyAccount: { home: account.home, managed: account.id !== SYSTEM_DATA_ACCOUNT_RESUME_ID }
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
  const matches = new Set(owners.filter((home) => home !== null))
  if (matches.size !== 1) {
    throw new VibeTerminalStartupRefusal(
      'Could not identify the account owning this Mistral Vibe session.'
    )
  }
  return { home: [...matches][0] }
}
