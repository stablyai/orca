import { lstat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { vibeMetadataFile } from '../../native-chat/transcript-history/mistral-vibe/vibe-metadata-file'
import { vibeStoreRevision } from '../../native-chat/transcript-history/mistral-vibe/vibe-store-revision'
import { isVibeSourceFileError } from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-session-error'
import { isVibeObject } from '../../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { vibeRecoveryJournalName } from './session-catalog'
import { readVibeSession } from './session-reader'

async function selectedRevision(directory: string) {
  try {
    const pointer = await vibeMetadataFile(directory, 'CURRENT', 64 * 1024)
    const bytes = await pointer?.read()
    if (!pointer || !bytes) {
      return undefined
    }
    const doc: unknown = JSON.parse(bytes.toString('utf8'))
    if (
      !isVibeObject(doc) ||
      doc.store_format !== 'mistral.vibe.unified-session-store/v1' ||
      doc.session_id !== basename(directory) ||
      doc.layout === 'log' ||
      typeof doc.generation !== 'string' ||
      !/^\d{16}$/.test(doc.generation)
    ) {
      return undefined
    }
    const generations = join(directory, 'generations')
    if (!(await lstat(generations)).isDirectory()) {
      return undefined
    }
    const projection = await vibeMetadataFile(
      join(generations, doc.generation),
      'projection-state.json',
      64 * 1024 * 1024
    )
    if (!projection) {
      return undefined
    }
    // The catalog can supply totals independently of a private projection.
    const name = vibeRecoveryJournalName(doc.snapshot_sequence)
    const journal = name
      ? await vibeMetadataFile(join(directory, 'journal'), name, Number.MAX_SAFE_INTEGER)
      : null
    return `projection:${pointer.revision}:${projection.revision}:${journal?.revision ?? ''}`
  } catch (error) {
    if (error instanceof SyntaxError || isVibeSourceFileError(error)) {
      return undefined
    }
    throw error
  }
}

export async function observeVibeUsageSource(path: string, previous?: string) {
  const previousWhole = previous?.startsWith('store:')
  let selected = previousWhole ? undefined : await selectedRevision(path)
  const wholeStore = async () => {
    const store = await vibeStoreRevision(path)
    return store && `store:${store.revision}`
  }
  let observed: Promise<string | undefined> | undefined
  const observeWhole = () => (observed ??= wholeStore())
  let revision = selected ?? (await observeWhole())
  return {
    get revision() {
      return revision
    },
    async read() {
      if (previousWhole) {
        selected = await selectedRevision(path)
      }
      revision = selected ?? (await observeWhole())
      return readVibeSession(path, async () => {
        // Imported public projections and log layouts also consume the rest of the private copy.
        revision = await observeWhole()
      })
    },
    async unchanged() {
      if (!revision) {
        return false
      }
      return (
        revision === (revision === selected ? await selectedRevision(path) : await wholeStore())
      )
    }
  }
}
