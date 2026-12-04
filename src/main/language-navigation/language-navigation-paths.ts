import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  isLanguageNavigationRelativePath,
  languageNavigationPositionSchema,
  type LanguageNavigationLocation
} from '../../shared/language-navigation/language-navigation-contract'
import { throwIfSignalAborted } from '../../shared/concurrency/abort-signal-reason'
import { asLanguageServerRecord } from './lsp-stdio-connection'

const RESULT_BYTES_LIMIT = 500 * 1024
const LOCATION_LIMIT = 10_000
const REALPATH_BATCH_SIZE = 32

export function navigationFilePath(uri: unknown): string | undefined {
  if (typeof uri !== 'string' || uri.length > 16_384) {
    return undefined
  }
  try {
    const url = new URL(uri)
    return url.protocol === 'file:' && !url.search && !url.hash ? fileURLToPath(url) : undefined
  } catch {
    return undefined
  }
}

export function navigationRelativePath(root: string, candidate: string): string | undefined {
  const path = relative(root, candidate).split(sep).join('/')
  return !isAbsolute(path) && isLanguageNavigationRelativePath(path) ? path : undefined
}

async function canonicalWorkspaceFile(
  root: string,
  candidate: string
): Promise<string | undefined> {
  if (!navigationRelativePath(root, candidate)) {
    return undefined
  }
  try {
    const resolved = await realpath(candidate)
    if (navigationRelativePath(root, resolved) && (await stat(resolved)).isFile()) {
      return resolved
    }
  } catch {
    // A removed, inaccessible or dangling path is not a navigation target.
  }
  return undefined
}

export async function workspaceDocumentUri(
  root: string,
  relativePath: string
): Promise<string | undefined> {
  if (!isLanguageNavigationRelativePath(relativePath)) {
    return undefined
  }
  const path = await canonicalWorkspaceFile(root, resolve(root, relativePath))
  return path && pathToFileURL(path).href
}

function parseLocation(input: unknown) {
  const entry = asLanguageServerRecord(input)
  const path = navigationFilePath(entry?.uri ?? entry?.targetUri)
  const range = asLanguageServerRecord(entry?.range ?? entry?.targetSelectionRange)
  const start = languageNavigationPositionSchema.safeParse(range?.start)
  const end = languageNavigationPositionSchema.safeParse(range?.end)
  if (
    !path ||
    !start.success ||
    !end.success ||
    end.data.line < start.data.line ||
    (end.data.line === start.data.line && end.data.character < start.data.character)
  ) {
    return undefined
  }
  return { path, range: { start: start.data, end: end.data } }
}

export async function normalizeLanguageServerLocations(
  root: string,
  result: unknown,
  signal: AbortSignal
): Promise<{ locations: LanguageNavigationLocation[]; truncated?: true }> {
  const candidates = Array.isArray(result) ? result : result == null ? [] : [result]
  const resolved = new Map<string, Promise<string | undefined>>()
  const seen = new Set<string>()
  const locations: LanguageNavigationLocation[] = []
  let bytes = 0

  for (let offset = 0; offset < candidates.length; offset += REALPATH_BATCH_SIZE) {
    throwIfSignalAborted(signal)
    const batch = await Promise.all(
      candidates.slice(offset, offset + REALPATH_BATCH_SIZE).map(async (candidate) => {
        const entry = parseLocation(candidate)
        if (!entry) {
          return null
        }
        let pending = resolved.get(entry.path)
        if (!pending) {
          pending = canonicalWorkspaceFile(root, entry.path)
          resolved.set(entry.path, pending)
        }
        const path = await pending
        const relativePath = path && navigationRelativePath(root, path)
        return relativePath ? { relativePath, range: entry.range } : null
      })
    )
    for (const location of batch) {
      if (!location) {
        continue
      }
      const key = JSON.stringify(location)
      if (!seen.has(key)) {
        bytes += Buffer.byteLength(key) + 1
        if (locations.length >= LOCATION_LIMIT || bytes > RESULT_BYTES_LIMIT) {
          return { locations, truncated: true }
        }
        seen.add(key)
        locations.push(location)
      }
    }
  }
  throwIfSignalAborted(signal)
  return { locations }
}
