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
  inputRef: RefObject<HTMLInputElement | null>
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
  inputRef,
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

  setPreview((prev) => ({
    resolvedPath: prev?.resolvedPath ?? basePath,
    entries: prev?.entries ?? [],
    filter: prev?.filter ?? '',
    error: null,
    loading: true
  }))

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
    // The filter after an unchanged path can be edited while its listing loads.
    const input = inputRef.current?.value ?? raw
    const latest =
      committedPrefix(input) === committedPrefix(raw) ? parsePathInput(input, pathFlavor) : parsed
    setPreview({
      resolvedPath: finalListing.resolvedPath,
      entries: finalListing.entries,
      filter: latest.mode === 'path' ? latest.trailingFilter : parsed.trailingFilter,
      error: null,
      loading: false
    })
  } catch (err) {
    if (gen !== previewGenRef.current) {
      return
    }
    setPreview({
      resolvedPath: currentPath,
      entries: [],
      filter: '',
      error: readIpcErrorDetail(err) ?? String(err),
      loading: false
    })
  }
}

// Portion before the final separator; distinguishes filter-only edits from committed-path changes.
// A path with no separator (`.`, `..`, `~`, `C:`) names its own directory, so it is its own prefix.
export function committedPrefix(raw: string): string {
  const i = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'))
  return i === -1 ? raw : raw.slice(0, i + 1)
}
