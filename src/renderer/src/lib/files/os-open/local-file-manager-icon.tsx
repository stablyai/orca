import type React from 'react'
import finderIconUrl from '@/assets/file-managers/finder.svg?url'
import fileExplorerIconUrl from '@/assets/file-managers/file-explorer.svg?url'
import fileManagerIconUrl from '@/assets/file-managers/file-manager.svg?url'
import { cn } from '@/lib/class-names'
import { getLocalFileManager, type LocalFileManager } from './local-file-manager-label'

const FILE_MANAGER_ICONS: Record<LocalFileManager, string> = {
  finder: finderIconUrl,
  'file-explorer': fileExplorerIconUrl,
  'file-manager': fileManagerIconUrl
}

export function LocalFileManagerIcon({
  fileManager,
  size = 14,
  className
}: {
  fileManager?: LocalFileManager
  size?: number
  className?: string
}): React.JSX.Element {
  const resolved = fileManager ?? getLocalFileManager()
  return (
    <img
      src={FILE_MANAGER_ICONS[resolved]}
      width={size}
      height={size}
      alt=""
      aria-hidden
      className={cn('shrink-0', className)}
      style={{ borderRadius: 2 }}
    />
  )
}
