import { mkdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  rolloutTwinPath
} from '../rollouts/codex-rollout-compressed-twin'
import { isCodexSessionRolloutFileName } from '../rollouts/codex-session-file-listing'
import { StoreNames, readEntries } from './codex-history-store-names'
import { datedFolderOf, listDayFolders } from './codex-history-import-folders'
import { importHomeUnusableReason } from './codex-history-import-home-check'
import { copyConversationIntoStore } from './codex-history-import-conversation'
import { canHardLinkIn, pickImportForm } from './codex-history-import-staging'
import {
  removeAbandonedStagedImports,
  stagingRecordPath
} from './codex-history-import-staging-record'
import {
  hasUnsavedImportLedger,
  readImportLedger,
  createImportLedgerCheckpoint,
  type ImportedFolder,
  type ImportedSource
} from './codex-history-import-ledger'

const ARCHIVED = 'archived_sessions'
const LEDGER_SAVE_EVERY = 50

export type CodexHistoryImportArgs = {
  importHome: string
  storeHome: string
  ledgerPath: string
  indexPendingDir: string
  /** Names this run's staged copies, so a sweep leaves them alone. */
  runId: string
  /** The import setting is unchanged and Orca isn't quitting. */
  isCurrent: () => boolean
  /** Resolves once no launch waits for the history queue. */
  waitForLaunches: () => Promise<void>
  /** Runs a short publish job inside the history queue. */
  publish: <T>(job: () => Promise<T>) => Promise<T>
}

function rolloutKey(name: string): string {
  return name.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
    ? name.slice(0, -COMPRESSED_ROLLOUT_SUFFIX.length)
    : name
}

type FolderResult = ImportedFolder & {
  copied: number
  stopped: boolean
  /** Ends the pass: the store can't take a copy. */
  halt?: 'no-hard-links' | 'failed'
}

function noteHandled(source: ImportedSource, handled: Set<string>, key: string): void {
  if (!handled.has(key)) {
    handled.add(key)
    source.handled.push(key)
  }
}

async function importFolder(
  args: CodexHistoryImportArgs,
  folder: string,
  source: ImportedSource,
  handled: Set<string>,
  store: StoreNames,
  seedOnly: boolean
): Promise<FolderResult | null> {
  const path = join(args.importHome, folder)
  let before: bigint
  try {
    before = (await stat(path, { bigint: true })).mtimeNs
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
  if (source.folders[folder]?.mtimeNs === String(before)) {
    return null
  }
  const archived = folder === ARCHIVED
  const target = archived ? ARCHIVED : folder
  let copied = 0
  let failed = false
  let targetReady = false
  // Each conversation is decided once, whichever forms it has here, so a stop keeps the progress.
  const forms = new Map<string, string[]>()
  for (const entry of await readEntries(path)) {
    if (entry.isFile() && isCodexSessionRolloutFileName(entry.name)) {
      const key = rolloutKey(entry.name)
      forms.set(key, [...(forms.get(key) ?? []), entry.name])
    }
  }
  for (const [key, keyForms] of forms) {
    if (seedOnly) {
      noteHandled(source, handled, key)
      continue
    }
    // One the user deleted stays deleted whichever form Codex leaves here.
    if (handled.has(key)) {
      continue
    }
    if (!args.isCurrent()) {
      return { copied, stopped: true }
    }
    // Copies yield to launches between conversations; a launch never waits behind one.
    await args.waitForLaunches()
    const otherFolder = archived ? datedFolderOf(key) : ARCHIVED
    const targetNames = await store.names(target)
    // Any form the store holds wins, here or filed in the other place, whatever its mtime.
    if (
      targetNames.has(key) ||
      targetNames.has(rolloutTwinPath(key)) ||
      (await store.holds(otherFolder, key))
    ) {
      noteHandled(source, handled, key)
      continue
    }
    const name = await pickImportForm(path, key, keyForms)
    if (!name) {
      failed = true
      continue
    }
    const targetDir = join(args.storeHome, target)
    if (!targetReady) {
      await mkdir(targetDir, { recursive: true })
      if (!(await canHardLinkIn(targetDir, args.runId))) {
        return { copied, stopped: false, halt: 'no-hard-links' }
      }
      await mkdir(args.indexPendingDir, { recursive: true })
      targetReady = true
    }
    const published = await copyConversationIntoStore(args, {
      from: join(path, name),
      targetDir,
      name,
      otherFolder: otherFolder ? join(args.storeHome, otherFolder) : null,
      isHandled: () => handled.has(key)
    })
    if (published === 'failed') {
      return { copied, stopped: false, halt: 'failed' }
    }
    if (published === 'refused') {
      failed = true
      continue
    }
    copied += published === 'copied' ? 1 : 0
    noteHandled(source, handled, key)
    targetNames.add(name)
  }
  const after = (await stat(path, { bigint: true })).mtimeNs
  // Settled only once every conversation in it was published or found in the store.
  return {
    copied,
    stopped: false,
    ...(!failed && after === before ? { mtimeNs: String(before) } : {})
  }
}

/** The ledger's entry for this folder; a replaced one starts afresh but keeps what was handled. */
function sourceToImport(
  known: ImportedSource | undefined,
  identity: string,
  ledgerRecovered: boolean | undefined
): ImportedSource {
  return known?.identity === identity
    ? known
    : {
        identity,
        handled: known?.handled ?? [],
        folders: {},
        // After a damaged ledger, passes only record what a folder it lost holds until one finishes.
        ...(known?.seeding || (ledgerRecovered && !known) ? { seeding: true } : {})
      }
}

/** True when the folder's result leaves the ledger something to save. */
function recordFolder(
  source: ImportedSource,
  folder: string,
  result: FolderResult,
  hasNewNames: boolean
): boolean {
  const entry: ImportedFolder = result.mtimeNs ? { mtimeNs: result.mtimeNs } : {}
  // A stop that changed nothing writes nothing, so the waiting launch isn't held by a save.
  const needsSave =
    result.copied > 0 ||
    hasNewNames ||
    JSON.stringify(entry) !== JSON.stringify(source.folders[folder] ?? {})
  source.folders[folder] = entry
  return needsSave
}

type ImportPass = {
  args: CodexHistoryImportArgs
  source: ImportedSource
  /** The ledger had this import folder before this pass. */
  wasKnown: boolean
  handled: Set<string>
  store: StoreNames
  writeCheckpoint: () => Promise<void>
  /** Some folder waits for a later pass. */
  unread: boolean
}

/** Imports the folders one by one and keeps the ledger saved, also after a stop or an error. */
async function importFolders(
  pass: ImportPass,
  folders: readonly string[]
): Promise<{ copied: number; stopped: boolean }> {
  const { args, source, handled, store } = pass
  const seedOnly = source.seeding === true
  let copied = 0
  let unsaved = 0
  let stopped = false
  const save = async (): Promise<void> => {
    await pass.writeCheckpoint()
    unsaved = 0
  }
  try {
    for (const folder of folders) {
      if (!args.isCurrent()) {
        stopped = true
        break
      }
      let result: FolderResult | null
      const handledBefore = handled.size
      try {
        result = await importFolder(args, folder, source, handled, store, seedOnly)
      } catch (error) {
        pass.unread = true
        // Names this folder copied before failing are kept: they must stay handled.
        unsaved += 1
        // One unreadable folder must not hold back the rest; the next pass reads it again.
        console.warn(
          `[codex-history-import] Could not read ${join(args.importHome, folder)}:`,
          error
        )
        continue
      }
      if (!result) {
        continue
      }
      if (recordFolder(source, folder, result, handled.size !== handledBefore)) {
        unsaved += 1
      }
      copied += result.copied
      stopped = result.stopped
      if (result.stopped || result.halt) {
        break
      }
      if (unsaved >= LEDGER_SAVE_EVERY) {
        await save()
      }
    }
  } finally {
    // Saved here, not by the caller: a stop must not wait before its progress is written.
    if (unsaved > 0 || !pass.wasKnown || hasUnsavedImportLedger(args.ledgerPath)) {
      await save()
    }
  }
  if (seedOnly && !stopped && !pass.unread) {
    delete source.seeding
    await save()
  }
  return { copied, stopped }
}

/**
 * Copies the import folder's rollouts that `~/.codex` lacks into it, never replacing one, so
 * /resume lists them; the ledger keeps each name handled, so one the user deleted stays deleted.
 * Runs outside the history queue and publishes each copy through `args.publish`.
 * Returns how many were copied, or null when it stopped early (progress so far is kept).
 */
export async function importCodexHistory(args: CodexHistoryImportArgs): Promise<number | null> {
  await removeAbandonedStagedImports(stagingRecordPath(args.ledgerPath)).catch((error: unknown) =>
    console.warn('[codex-history-import] Could not remove an abandoned staged copy:', error)
  )
  const reason = await importHomeUnusableReason(args.importHome, args.storeHome)
  if (reason) {
    if (reason !== 'missing') {
      console.warn(`[codex-history-import] Not importing from ${args.importHome}: ${reason}`)
    }
    return 0
  }
  const root = await stat(args.importHome, { bigint: true })
  const identity = `${root.dev}:${root.ino}`
  const sourceKey = normalizeRuntimePathForComparison(await realpath(args.importHome))
  const ledger = await readImportLedger(args.ledgerPath)
  const known = ledger.sources[sourceKey]
  const source = sourceToImport(known, identity, ledger.recovered)
  ledger.sources[sourceKey] = source
  const listing = await listDayFolders(args.importHome)
  const handled = new Set(source.handled)
  source.handled = [...handled]
  const { copied, stopped } = await importFolders(
    {
      args,
      source,
      wasKnown: known !== undefined,
      handled,
      store: new StoreNames(args.storeHome, args.runId),
      writeCheckpoint: createImportLedgerCheckpoint(args.ledgerPath, ledger, sourceKey),
      // Days under an unreadable year or month wait for a later pass.
      unread: !listing.complete
    },
    [ARCHIVED, ...listing.days]
  )
  if (copied > 0) {
    console.info(`[codex-history-import] Imported ${copied} conversations from ${args.importHome}`)
  }
  return stopped ? null : copied
}
