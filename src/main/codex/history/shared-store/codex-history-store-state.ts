import { realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { codexHomeStateKey } from '../../configuration/homes/codex-home-state'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import type { CodexHistoryMoveOutcome } from '../../../telemetry/codex-history-move-telemetry'

export const HISTORY_PASS_MOVE_OUTCOMES: Record<string, CodexHistoryMoveOutcome> = {
  shared: 'moved',
  busy: 'busy',
  'no-helper': 'no_lock_helper',
  private: 'refused',
  incomplete: 'incomplete',
  failed: 'failed'
}

export type HistoryPassTarget = {
  accountHome: string
  storeHome: string
  shared: boolean
  indexPendingDir?: string
}

export type HistoryPassOptions = {
  forLaunch?: boolean
  stillWanted?: () => boolean
  beforePass?: () => Promise<void>
}

export function historyStoreIdentity(
  home: string,
  platform: NodeJS.Platform = process.platform
): string {
  return normalizeRuntimePathForLocalPlatform(home, platform)
}

export async function isSettledHistoryPassCurrent(
  accountHome: string,
  storeHome: string,
  shared: boolean,
  settled: () => string | false | undefined
): Promise<boolean> {
  if (!shared) {
    return settled() === false
  }
  const target = await resolveHistoryPassTarget(accountHome, storeHome, true)
  return !!target.indexPendingDir && settled() === historyStoreIdentity(target.storeHome)
}

export async function assertHistoryLaunchReady(ready: Promise<boolean>): Promise<void> {
  if (!(await ready)) {
    throw new Error('Codex history must settle at the selected store before launching.')
  }
}

export async function resolveHistoryPassTarget(
  accountHome: string,
  storeHome: string,
  shared: boolean
): Promise<HistoryPassTarget> {
  const state = await resolveHistoryStoreState(storeHome).catch((error) => {
    console.warn('[codex-account-history] Could not resolve the history store', error)
    return null
  })
  return {
    accountHome,
    storeHome: state?.storeHome ?? storeHome,
    shared,
    indexPendingDir: state?.indexPendingDir
  }
}

// A first import may create the store under a symlinked parent.
async function resolveStorePath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    const parent = dirname(path)
    if (!isDefinitiveAbsence(error) || parent === path) {
      throw error
    }
    return join(await resolveStorePath(parent), basename(path))
  }
}

async function assertSelectedHistoryStore(storeHome: string): Promise<void> {
  const selected = getSystemCodexHomePath()
  const current = await resolveStorePath(selected)
  if (
    getSystemCodexHomePath() !== selected ||
    historyStoreIdentity(current) !== historyStoreIdentity(storeHome)
  ) {
    throw new Error('The selected Codex history store changed during sharing.')
  }
}

export function historyStoreGuard(storeHome: string) {
  let failure: Error | undefined
  return {
    rejected: () => failure !== undefined,
    assertCurrent: async () => {
      if (failure) {
        throw failure
      }
      try {
        await assertSelectedHistoryStore(storeHome)
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error))
        throw failure
      }
    }
  }
}

export async function resolveHistoryStoreState(storeHome: string) {
  const resolvedHome = await resolveStorePath(storeHome)
  const key = codexHomeStateKey(resolvedHome)
  const dir = join(getOrcaUserDataPath(), 'codex-account-history')
  const suffix = key ? `-${key}` : ''
  const pendingKey =
    key || createHash('sha256').update(historyStoreIdentity(resolvedHome)).digest('hex')
  return {
    storeHome: resolvedHome,
    ledgerPath: join(dir, `import-ledger${suffix}.json`),
    indexPendingDir: join(dir, `index-pending-${pendingKey}`)
  }
}

export async function isHistoryIndexPendingStoreCurrent(
  pendingDir: string,
  storeHome: string
): Promise<boolean> {
  const state = await resolveHistoryStoreState(storeHome)
  return (
    historyStoreIdentity(state.storeHome) === historyStoreIdentity(storeHome) &&
    historyStoreIdentity(state.indexPendingDir) === historyStoreIdentity(pendingDir)
  )
}
