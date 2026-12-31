import type { Dispatch, RefObject, SetStateAction } from 'react'
import { joinHostBrowsePath, parentHostBrowsePath } from '#shared/file-access/host-browse-paths'
import {
  parsePathInput,
  resolveSegmentStep,
  type DirEntry
} from './remote-file-browser-entry-actions'
import type { FetchListing } from './use-remote-file-browser-listing'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type PreviewState = {
  resolvedPath: string
  entries: DirEntry[]
  filter: string
  error: string | null
  loading: boolean
}

type ResolvePathInputArgs = {
  raw: string
  resolvedPath: string
  pathFlavor: FilesystemPathFlavor
  fetchListing: FetchListing
  homePathRef: RefObject<string | null>
  previewGenRef: RefObject<number>
  lastCommittedPrefixRef: RefObject<string>
  setPreview: Dispatch<SetStateAction<PreviewState | null>>
}

export async function resolvePathInput({
  raw,
  resolvedPath,
  pathFlavor,
  fetchListing,
  homePathRef,
  previewGenRef,
  lastCommittedPrefixRef,
  setPreview
}: ResolvePathInputArgs): Promise<void> {
  const parsed = parsePathInput(raw, pathFlavor)
  if (parsed.mode !== 'path') {
    return
  }
  const gen = ++previewGenRef.current

  if (parsed.invalid) {
    setPreview({
      resolvedPath,
      entries: [],
      filter: '',
      error: parsed.invalid,
      loading: false
    })
    return
  }

  // Resolve and cache the remote home before walking a home-relative path.
  let basePath: string
  if (parsed.base === 'root') {
    basePath = '/'
  } else if (parsed.base === 'drive') {
    basePath = parsed.driveRoot ?? '/'
  } else if (parsed.base === 'home') {
    if (!homePathRef.current) {
      setPreview({
        resolvedPath,
        entries: [],
        filter: '',
        error: null,
        loading: true
      })
      try {
        const home = await fetchListing('~')
        if (gen !== previewGenRef.current) {
          return
        }
        homePathRef.current = home.resolvedPath
      } catch (err) {
        if (gen !== previewGenRef.current) {
          return
        }
        setPreview({
          resolvedPath,
          entries: [],
          filter: '',
          error: readIpcErrorDetail(err) ?? String(err),
          loading: false
        })
        return
      }
    }
    basePath = homePathRef.current!
  } else {
    basePath = resolvedPath
  }

  // Reading the previewed path again leaves its listing usable, also when the read fails. Only the
  // folder spelled as typed: `app/` can show `application` until a real `app` appears.
  const typedDirectory = parsed.committedSegments.reduce(
    (dir, segment) =>
      segment === '.'
        ? dir
        : segment === '..'
          ? parentHostBrowsePath(dir, pathFlavor)
          : joinHostBrowsePath(dir, segment, pathFlavor),
    basePath
  )
  const rereads = committedPrefix(raw) === lastCommittedPrefixRef.current
  const keptListing = (prev: PreviewState | null): PreviewState | null =>
    rereads && prev?.resolvedPath === typedDirectory && !prev.loading && !prev.error ? prev : null

  setPreview(
    (prev) =>
      keptListing(prev) ?? {
        resolvedPath: prev?.resolvedPath ?? basePath,
        entries: prev?.entries ?? [],
        filter: prev?.filter ?? '',
        error: null,
        loading: true
      }
  )

  let currentPath = basePath
  try {
    for (const segment of parsed.committedSegments) {
      const listing = await fetchListing(currentPath)
      if (gen !== previewGenRef.current) {
        return
      }
      const outcome = resolveSegmentStep(segment, currentPath, listing.entries)
      if (outcome.type === 'error') {
        setPreview({
          resolvedPath: currentPath,
          entries: listing.entries,
          filter: '',
          error: outcome.message,
          loading: false
        })
        return
      }
      if (outcome.type === 'stay') {
        if (segment === '..') {
          currentPath = parentHostBrowsePath(currentPath, listing.pathFlavor)
        }
        continue
      }
      currentPath = joinHostBrowsePath(currentPath, outcome.name, listing.pathFlavor)
    }

    const finalListing = await fetchListing(currentPath)
    if (gen !== previewGenRef.current) {
      return
    }
    lastCommittedPrefixRef.current = committedPrefix(raw)
    setPreview((prev) => ({
      resolvedPath: finalListing.resolvedPath,
      entries: finalListing.entries,
      // A listing kept on screen can be filtered further meanwhile.
      filter: keptListing(prev)?.filter ?? parsed.trailingFilter,
      error: null,
      loading: false
    }))
  } catch (err) {
    if (gen !== previewGenRef.current) {
      return
    }
    setPreview(
      (prev) =>
        keptListing(prev) ?? {
          resolvedPath: currentPath,
          entries: [],
          filter: '',
          error: readIpcErrorDetail(err) ?? String(err),
          loading: false
        }
    )
  }
}

// Portion before the final separator; distinguishes filter-only edits from committed-path changes.
// A path with no separator (`.`, `..`, `~`, `C:`) names its own directory, so it is its own prefix.
export function committedPrefix(raw: string): string {
  const i = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'))
  return i === -1 ? raw : raw.slice(0, i + 1)
}
