import type { CSSProperties } from 'react'
import { ChevronRight, CircleAlert, Link, Loader2 } from 'lucide-react'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'

export const FILE_EXPLORER_ROW_CLASS =
  'flex w-full items-center gap-1 rounded-sm px-2 py-1 text-left text-xs transition-colors'

/** Shared file-tree presentation; callers own selection, navigation and permitted actions. */
export function FileExplorerEntry({
  name,
  filePath = name,
  directory,
  expanded = false,
  loading = false,
  failed = false,
  symlink = false,
  labelClassName,
  labelStyle
}: {
  name: string
  filePath?: string
  directory: boolean
  expanded?: boolean
  loading?: boolean
  failed?: boolean
  symlink?: boolean
  labelClassName?: string
  labelStyle?: CSSProperties
}): React.JSX.Element {
  return (
    <>
      {directory ? (
        <>
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              expanded && 'rotate-90'
            )}
          />
          {loading ? (
            <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
          ) : failed ? (
            <CircleAlert className="size-3 shrink-0 text-destructive" />
          ) : (
            <FolderIcon
              folderPath={name}
              open={expanded}
              className="size-3 shrink-0 text-muted-foreground"
            />
          )}
        </>
      ) : (
        <>
          <span className="size-3 shrink-0" />
          {symlink ? (
            <Link className="size-3 shrink-0 text-muted-foreground" />
          ) : (
            <FileTypeIcon filePath={filePath} className="size-3 shrink-0 text-muted-foreground" />
          )}
        </>
      )}
      <span className={cn('truncate', labelClassName)} style={labelStyle}>
        {name}
      </span>
    </>
  )
}
