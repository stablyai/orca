import React from 'react'
import { ChevronRight, ArrowUp, Home } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  driveBreadcrumbPath,
  isUncBrowsePath,
  splitBrowsePath
} from '../../../../../shared/file-access/host-browse-paths'
import type { FilesystemPathFlavor } from '../../../../../shared/file-access/filesystem-path-flavor'

type RemoteFileBrowserBreadcrumbsProps = {
  resolvedPath: string
  pathFlavor: FilesystemPathFlavor
  loading: boolean
  navigate: (dirPath: string) => void
  navigateUp: () => void
}

export function RemoteFileBrowserBreadcrumbs({
  resolvedPath,
  pathFlavor,
  loading,
  navigate,
  navigateUp
}: RemoteFileBrowserBreadcrumbsProps): React.JSX.Element {
  const t = useTranslate()
  // Retain drive separator shape when reconstructing breadcrumb paths.
  const browseParts = splitBrowsePath(resolvedPath, pathFlavor)
  const pathSegments = browseParts.segments
  const isUncRoot = browseParts.kind === 'drive' && isUncBrowsePath(browseParts.driveRoot)
  const breadcrumbPathTo = (segmentIndex: number): string =>
    browseParts.kind === 'drive'
      ? driveBreadcrumbPath(browseParts.driveRoot, browseParts.segments, segmentIndex)
      : `/${browseParts.segments.slice(0, segmentIndex + 1).join('/')}`

  return (
    <div className="flex items-center gap-0.5 min-h-[28px] overflow-x-auto scrollbar-none">
      <button
        type="button"
        onClick={navigateUp}
        disabled={resolvedPath === '/' || loading}
        aria-label={t('auto.components.sidebar.RemoteFileBrowser.parentFolder', 'Parent folder')}
        className="shrink-0 p-1 rounded hover:bg-accent disabled:opacity-30 transition-colors cursor-pointer disabled:cursor-default"
      >
        <ArrowUp className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={() => navigate('~')}
        disabled={loading}
        aria-label={t('auto.components.sidebar.RemoteFileBrowser.homeFolder', 'Home folder')}
        className="shrink-0 p-1 rounded hover:bg-accent transition-colors cursor-pointer"
      >
        <Home className="size-3.5" />
      </button>
      <div className="flex items-center gap-0 text-[11px] text-muted-foreground ml-1 min-w-0">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="shrink-0 hover:text-foreground transition-colors cursor-pointer px-0.5"
        >
          /
        </button>
        {browseParts.kind === 'drive' && (
          <>
            <ChevronRight className="size-2.5 shrink-0 text-muted-foreground/50" />
            <button
              type="button"
              onClick={() => navigate(browseParts.driveRoot)}
              className={cn(
                'truncate hover:text-foreground transition-colors cursor-pointer px-0.5',
                !isUncRoot && 'max-w-[120px]',
                pathSegments.length === 0 && 'text-foreground font-medium'
              )}
            >
              {isUncRoot
                ? browseParts.driveRoot.replace(/[\\/]+$/, '')
                : browseParts.driveRoot.slice(0, 2)}
            </button>
          </>
        )}
        {pathSegments.map((segment, i) => (
          <React.Fragment key={breadcrumbPathTo(i)}>
            <ChevronRight className="size-2.5 shrink-0 text-muted-foreground/50" />
            <button
              type="button"
              onClick={() => navigate(breadcrumbPathTo(i))}
              className={cn(
                'truncate max-w-[120px] hover:text-foreground transition-colors cursor-pointer px-0.5',
                i === pathSegments.length - 1 && 'text-foreground font-medium',
                // A long server and share must not squeeze out the current folder.
                isUncRoot && i === pathSegments.length - 1 && 'shrink-0'
              )}
            >
              {segment}
            </button>
          </React.Fragment>
        ))}
      </div>
    </div>
  )
}
