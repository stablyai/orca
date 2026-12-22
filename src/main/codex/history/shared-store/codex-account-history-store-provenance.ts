import { join } from 'node:path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import {
  readManifest,
  recordCodexHistoryLeftBehind
} from './codex-account-history-cleanup-manifest'
import { HISTORY_DIRECTORIES, isSameDirectory } from './codex-account-history-fastpath'

export async function previousHistoryStore(
  accountHome: string,
  storeHome: string
): Promise<string | null> {
  const manifest = await readManifest(accountHome)
  if (
    !manifest ||
    manifest === 'newer' ||
    manifest.storeHome === storeHome ||
    (await isSameDirectory(manifest.storeHome, storeHome))
  ) {
    return null
  }
  return manifest.storeHome
}

export async function recordHistoryStoreBeforeLinking(
  accountHome: string,
  storeHome: string
): Promise<void> {
  await recordCodexHistoryLeftBehind({
    accountHome,
    storeHome,
    outcome: 'incomplete',
    databasesMovedToStore: false
  })
  const manifest = await readManifest(accountHome)
  if (!manifest || manifest === 'newer' || manifest.storeHome !== storeHome) {
    throw new Error('Could not record the Codex history store before linking')
  }
}

export async function hasUnaccountedHistoryLinks(accountHome: string): Promise<boolean> {
  const links = await Promise.all(
    [...HISTORY_DIRECTORIES].map(async (name) =>
      (await lstatIfPresent(join(accountHome, name)))?.isSymbolicLink()
    )
  )
  return links.some(Boolean)
}

export async function assertPrivateCodexHistory(accountHome: string): Promise<void> {
  if (await hasUnaccountedHistoryLinks(accountHome)) {
    throw new Error('Detach shared Codex history before resuming with private history.')
  }
}
