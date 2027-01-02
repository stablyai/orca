import { useEffect, useState } from 'react'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import type { LocalFileAccess } from '#shared/file-access/local-file-access'

/** A playable URL for a local video, by default one the user opened from a chat: the media scheme streams it by
 *  range. `failed` once it can't be read (moved, deleted, not reachable from here); `folder` when
 *  that is because the path is a folder (named like a video), which opens as a folder does.
 *  `checked` once the path is known to be a folder or not; the read may still be running. */
export function useNativeChatVideoSrc(
  path: string | null,
  access: LocalFileAccess = userNamedFileAccess()
): {
  src: string | null
  failed: boolean
  folder: boolean
  checked: boolean
} {
  const [state, setState] = useState<{
    path: string
    src: string | null
    failed: boolean
    folder: boolean
  } | null>(null)
  useEffect(() => {
    if (!path) {
      return
    }
    let live = true
    const settle = (src: string | null, folder = false): void => {
      if (live) {
        setState({ path, src, failed: !src, folder })
      }
    }
    // Checked first: a range preview is minted from the name alone, so a folder would get a URL.
    // A stat that fails leaves the read to say whether the file can be played.
    void window.api.fs
      .stat({ filePath: path, access })
      .then(
        (stat) => stat.isDirectory,
        () => false
      )
      .then((folder) => {
        if (folder) {
          settle(null, true)
          return
        }
        // Not a folder: the viewer can show, loading, while the read runs. A reopen keeps the URL
        // it had until the read answers.
        if (live) {
          setState((prev) =>
            prev?.path === path && !prev.folder
              ? prev
              : { path, src: null, failed: false, folder: false }
          )
        }
        return window.api.fs
          .readFile({ filePath: path, access, rangePreview: true })
          .then((result) => settle(result.mediaUrl ?? null))
      })
      .catch(() => settle(null))
    return () => {
      live = false
    }
  }, [path, access])
  return state && state.path === path
    ? { src: state.src, failed: state.failed, folder: state.folder, checked: true }
    : { src: null, failed: false, folder: false, checked: false }
}
