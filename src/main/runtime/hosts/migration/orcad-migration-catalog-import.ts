import type {
  OptionalStorePartsPick,
  StoreParts
} from '../../../persistence/loading-store/store-parts'
import type {
  OrcadMigrationCatalogAbortResult,
  OrcadMigrationCatalogReference,
  OrcadMigrationCatalogReferenceAbortResult,
  OrcadMigrationCatalogState,
  OrcadMigrationManifest
} from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { OrcadMigrationBlobDescriptor } from '../../../../shared/orcad-migration/orcad-migration-blob-transfer'
import type { Store } from '../../../persistence/loading-store/store'

/** A moved history waits while a shell runs in its worktree: that shell would overwrite it. */
type WorktreeHasLiveShells = (worktreeId: string) => boolean

type OrcadMigrationCatalogFlushStore = Partial<Pick<Store, 'flushPendingOrThrowAsync'>>
type OrcadMigrationBlobInstallStore = OptionalStorePartsPick<{
  orcadBlobInstalls: 'installOrcadMigrationReceivedBlobs'
}>
type OrcadMigrationCatalogImportStore<Method extends keyof StoreParts['orcadCatalogImports']> =
  OrcadMigrationCatalogFlushStore & OptionalStorePartsPick<{ orcadCatalogImports: Method }>

export async function stageOrcadMigrationCatalogDurably(args: {
  store: OrcadMigrationCatalogImportStore<'stageOrcadMigrationCatalog'>
  manifest: OrcadMigrationManifest
  signal?: AbortSignal
}): Promise<OrcadMigrationCatalogState> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.parts!.orcadCatalogImports!.stageOrcadMigrationCatalog!(args.manifest)
  await flushMigrationState(args.store, args.signal)
  return result
}

export async function commitStagedOrcadMigrationCatalogDurably(args: {
  store: OrcadMigrationCatalogImportStore<'commitStagedOrcadMigrationCatalog'> &
    OrcadMigrationBlobInstallStore
  manifest: OrcadMigrationManifest
  signal?: AbortSignal
  expectedBlobs?: readonly OrcadMigrationBlobDescriptor[]
  onDurableCommit: () => void
  worktreeHasLiveShells?: WorktreeHasLiveShells
}): Promise<OrcadMigrationCatalogState> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.parts!.orcadCatalogImports!.commitStagedOrcadMigrationCatalog!(
    args.manifest,
    args.expectedBlobs ? { expectedBlobs: args.expectedBlobs } : {}
  )
  await flushMigrationState(args.store, args.signal)
  args.onDurableCommit()
  installReceivedBlobs(args.store, args.manifest, args.worktreeHasLiveShells)
  return result
}

/** After the durable commit, on its retries and state queries; the store load retries too. */
function installReceivedBlobs(
  store: OrcadMigrationBlobInstallStore,
  manifest: OrcadMigrationManifest,
  worktreeHasLiveShells: WorktreeHasLiveShells | undefined
): void {
  try {
    store.parts?.orcadBlobInstalls?.installOrcadMigrationReceivedBlobs?.(manifest, {
      worktreeHasLiveShells
    })
  } catch (error) {
    // The catalog is committed; a failed install keeps its blob for the next retry.
    console.error('[orcad-migration] installing received blobs failed:', error)
  }
}

export async function abortStagedOrcadMigrationCatalogDurably(args: {
  store: OrcadMigrationCatalogImportStore<'abortStagedOrcadMigrationCatalog'>
  manifest: OrcadMigrationManifest
  signal?: AbortSignal
}): Promise<OrcadMigrationCatalogAbortResult> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.parts!.orcadCatalogImports!.abortStagedOrcadMigrationCatalog!(
    args.manifest
  )
  // An already-absent retry may follow an in-memory abort whose flush failed.
  if (result.state === 'absent') {
    await flushMigrationState(args.store, args.signal)
    return { ...result, durableAbsent: true }
  }
  return result
}

export async function abortStagedOrcadMigrationCatalogByReferenceDurably(args: {
  store: OrcadMigrationCatalogImportStore<'abortStagedOrcadMigrationCatalogByReference'>
  reference: OrcadMigrationCatalogReference
  signal?: AbortSignal
}): Promise<OrcadMigrationCatalogReferenceAbortResult> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.parts!.orcadCatalogImports!
    .abortStagedOrcadMigrationCatalogByReference!(args.reference)
  await flushMigrationState(args.store, args.signal)
  // Either answer is flushed first, so a source that cannot re-send the manifest may act on it.
  return result.state === 'absent'
    ? { ...result, durableAbsent: true }
    : { ...result, durableCommitted: true }
}

export function getOrcadMigrationCatalogState(args: {
  store: OrcadMigrationCatalogImportStore<'getOrcadMigrationCatalogState'> &
    OrcadMigrationBlobInstallStore
  manifest: OrcadMigrationManifest
  worktreeHasLiveShells?: WorktreeHasLiveShells
}): OrcadMigrationCatalogState {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.parts!.orcadCatalogImports!.getOrcadMigrationCatalogState!(
    args.manifest
  )
  if (result.state === 'committed') {
    installReceivedBlobs(args.store, args.manifest, args.worktreeHasLiveShells)
  }
  return result
}

function flushMigrationState(
  store: OrcadMigrationCatalogFlushStore,
  signal?: AbortSignal
): Promise<void> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  return store.flushPendingOrThrowAsync!({
    signal,
    drainToStableGeneration: false
  })
}
