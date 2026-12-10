import { useEffect, useState } from 'react'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'

/** A playable URL for a local video the user opened from a chat: the media scheme streams it by
 *  range. `failed` once it can't be read (moved, deleted, not reachable from here); `folder` when
 *  that is because the path is a folder (named like a video), which opens as a folder does.
 *  `settled` once the read has answered for this path, either way. */
export function useNativeChatVideoSrc(path: string | null): {
  src: string | null
  failed: boolean
  folder: boolean
  settled: boolean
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
    const access = userNamedFileAccess()
    void window.api.fs
      .stat({ filePath: path, access })
      .then(
        (stat) => stat.isDirectory,
        () => false
      )
      .then((folder) =>
        folder
          ? settle(null, true)
          : window.api.fs
              .readFile({ filePath: path, access, rangePreview: true })
              .then((result) => settle(result.mediaUrl ?? null))
      )
      .catch(() => settle(null))
    return () => {
      live = false
    }
  }, [path])
  return state && state.path === path
    ? { src: state.src, failed: state.failed, folder: state.folder, settled: true }
    : { src: null, failed: false, folder: false, settled: false }
}
