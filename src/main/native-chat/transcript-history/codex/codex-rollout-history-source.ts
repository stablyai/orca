import { basename, dirname, join } from 'node:path'
import { stat } from 'node:fs/promises'
import { forEachSessionFile } from '../../../ai-vault/discovery/session-scanner-discovery'
import { admitTranscriptPath } from '../../transcript-discovery/transcript-path-admission'

function rolloutIds(path: string) {
  return basename(path).match(
    /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.jsonl(?:\.zst)?$/i
  )
}

export function codexPhysicalRolloutId(path: string): string | null {
  const match = rolloutIds(path)
  return (match?.[2] ?? match?.[1])?.toLowerCase() ?? null
}

export async function codexHistorySources(
  filePath: string,
  roots?: readonly string[],
  unique = false,
  onlyThreadPage?: string
) {
  let stores: string[] | undefined
  let selected = filePath
  for (const root of roots ?? []) {
    const name = basename(root)
    const candidates =
      name === 'sessions' || name === 'archived_sessions'
        ? [join(dirname(root), 'sessions'), join(dirname(root), 'archived_sessions')]
        : [root]
    for (const store of candidates) {
      const admitted = await admitTranscriptPath(store, filePath)
      if (admitted) {
        stores = candidates
        selected = admitted.path
        break
      }
    }
    if (stores) {
      break
    }
  }
  if (roots?.length && !stores) {
    throw new Error('The conversation is outside its account storage.')
  }
  const threadId = onlyThreadPage?.toLowerCase()
  const selectedId = codexPhysicalRolloutId(selected)
  if (threadId && rolloutIds(selected)?.[1].toLowerCase() !== threadId) {
    throw new Error('The selected rollout does not identify its thread.')
  }
  const paths = new Map<string, string>()
  const ambiguous = new Set<string>()
  let indexedStores = 0
  return { path: selected, resolve }

  async function resolve(id: string): Promise<string> {
    if (!stores) {
      throw new Error('The conversation history account is unavailable.')
    }
    const key = id.toLowerCase()
    while ((unique || !paths.has(key)) && indexedStores < stores.length) {
      const indexed = new Map<string, string>()
      await forEachSessionFile(
        stores[indexedStores],
        'codex',
        [],
        { extensions: new Set(['.jsonl', '.zst']), strictErrors: true },
        (path) => {
          const ids = rolloutIds(path)
          const physicalId = (ids?.[2] ?? ids?.[1])?.toLowerCase()
          if (!physicalId) {
            return
          }
          if (threadId && ids?.[1].toLowerCase() === threadId && physicalId !== selectedId) {
            throw new Error('The active thread page is ambiguous without a Codex index.')
          }
          const previous = indexed.get(physicalId)
          if (unique && (previous || paths.has(physicalId))) {
            ambiguous.add(physicalId)
          }
          // Prefer a plain file over its compressed sibling within this store.
          if (!previous || `${path}.zst` === previous) {
            indexed.set(physicalId, path)
          }
        }
      )
      for (const [physicalId, path] of indexed) {
        if (!paths.has(physicalId)) {
          paths.set(physicalId, path)
        }
      }
      indexedStores += 1
    }
    const found = paths.get(key)
    if (found && !ambiguous.has(key)) {
      for (const store of stores) {
        const admitted = await admitTranscriptPath(store, found)
        if (admitted) {
          return admitted.path
        }
      }
    }
    throw new Error('The conversation history source is unavailable.')
  }
}

export type CodexHistorySources = Awaited<ReturnType<typeof codexHistorySources>>

/** Pin each physical file across both import verification and rendering. */
export async function verifiedCodexHistorySources(
  filePath: string,
  roots: readonly string[],
  onlyThreadPage?: string
) {
  const index = await codexHistorySources(filePath, roots, true, onlyThreadPage)
  const files = new Map<string, { path: string; stamp: string }>()
  const stamp = async (path: string) => {
    const info = await stat(path, { bigint: true })
    return `${info.dev}:${info.ino}:${info.size}:${info.ctimeNs}`
  }
  async function resolve(id: string) {
    const saved = files.get(id)
    if (saved) {
      return saved.path
    }
    const path = await index.resolve(id)
    files.set(id, { path, stamp: await stamp(path) })
    return path
  }
  const id = codexPhysicalRolloutId(index.path)
  if (id && (await resolve(id)) !== index.path) {
    throw new Error('The selected rollout is ambiguous.')
  }
  return {
    path: index.path,
    resolve,
    async verify() {
      const fresh = await codexHistorySources(filePath, roots, true, onlyThreadPage)
      for (const [id, file] of files) {
        if ((await fresh.resolve(id)) !== file.path || (await stamp(file.path)) !== file.stamp) {
          throw new Error('The conversation history source changed during export.')
        }
      }
    }
  }
}
