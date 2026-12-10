import { basename, dirname, relative } from 'node:path'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID,
  VIBE_RESUME_FILE_ENV
} from '../../shared/agent-launch/environment/managed-data-account-resume'
import { vibeHistoryHomes } from './vibe-transcript'
import { vibeSessionRoot } from './vibe-session-paths'
import { VibeTerminalStartupRefusal } from './vibe-worktree-startup'
import { getManagedDataAccountService } from '../managed-data-accounts/service'

export async function resolveVibeHistoryStores(): Promise<{ home: string; rootDir: string }[]> {
  const stores = await Promise.allSettled(
    vibeHistoryHomes().map(async (home) => ({ home, rootDir: await vibeSessionRoot(home) }))
  )
  return stores.flatMap((store) => (store.status === 'fulfilled' ? [store.value] : []))
}

/** A custom save_dir can place CURRENT anywhere, so resolve it against the host's own scanner roots. */
export async function resolveVibeHistoryResumeEnv(
  env: Record<string, string>,
  nativeHost: boolean
): Promise<Record<string, string>> {
  const { [VIBE_RESUME_FILE_ENV]: filePath, ...launchEnv } = env
  if (!nativeHost) {
    return launchEnv
  }
  const root = dirname(dirname(filePath))
  const owners = (await resolveVibeHistoryStores()).filter(
    (store) => relative(store.rootDir, root) === ''
  )
  if (owners.length !== 1) {
    throw new VibeTerminalStartupRefusal(
      'Could not identify the account owning this Mistral Vibe session.'
    )
  }
  const managed = getManagedDataAccountService().environmentForHome('mistral-vibe', owners[0].home)
  return {
    ...launchEnv,
    [MANAGED_DATA_ACCOUNT_RESUME_ENV]: managed
      ? basename(dirname(managed.VIBE_HOME))
      : SYSTEM_DATA_ACCOUNT_RESUME_ID
  }
}
