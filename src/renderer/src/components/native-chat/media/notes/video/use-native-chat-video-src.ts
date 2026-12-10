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
    // Checked only once the read failed: a video that plays costs nothing more.
    const failed = (): Promise<void> =>
      window.api.fs
        .stat({ filePath: path, access: userNamedFileAccess() })
        .then((stat) => settle(null, stat.isDirectory))
        .catch(() => settle(null))
    window.api.fs
      .readFile({ filePath: path, access: userNamedFileAccess(), rangePreview: true })
      .then((result) => (result.mediaUrl ? settle(result.mediaUrl) : failed()))
      .catch(failed)
    return () => {
      live = false
    }
  }, [path])
  return state && state.path === path
    ? { src: state.src, failed: state.failed, folder: state.folder, settled: true }
    : { src: null, failed: false, folder: false, settled: false }
}
