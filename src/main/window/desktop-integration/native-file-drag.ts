import { isAbsolute } from 'node:path'
import { nativeImage, type WebContents } from 'electron'
import dragIconPath from '../../../../resources/icon.png?asset'

const DRAG_ICON_SIZE = 32

/** Hands a renderer's drag to the OS as real files. Linux has no `DownloadURL`, so other apps see nothing else. */
export function startNativeFileDrag(sender: WebContents, paths: unknown): void {
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    !paths.every((path) => typeof path === 'string' && isAbsolute(path))
  ) {
    throw new Error('Native file drag needs absolute file paths')
  }
  const icon = nativeImage
    .createFromPath(dragIconPath)
    .resize({ width: DRAG_ICON_SIZE, height: DRAG_ICON_SIZE })
  sender.startDrag({ file: paths[0], files: paths, icon })
}
