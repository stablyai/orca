import { createContext, useContext, type MouseEvent, type ReactNode } from 'react'
import { AlertCircle } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'
import {
  uploadProgressPercent,
  type NativeChatStagedUploadState
} from '@/store/native-chat/drafts/native-chat-staged-uploads'
import { NativeChatUploadProgressRing } from './NativeChatUploadProgressRing'

export const NativeChatComposerHostOfflineContext = createContext<{
  hostOffline: boolean
  scope?: string
} | null>(null)

/** The card's single open target; its label starts the card's accessible name and its tooltip says where it goes. */
export type NativeChatFileCardAction = {
  label: string
  tooltip: string
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void
}

/**
 * One file a chat message carries: a type icon, its name and a meta line; clicking opens it. `row` is the
 * dense turn-summary line; `card` is the two-line attachment card. Without an action it is inert.
 */
export function NativeChatFileCard({
  variant,
  path,
  name,
  hoverName = name,
  detail,
  meta,
  uploadState,
  action,
  preview,
  findEntry
}: {
  variant: 'row' | 'card'
  path: string
  name: string
  /** What hovering an inert card shows, when the name alone is ambiguous. */
  hoverName?: string
  /** The directory shown after the name in a row. */
  detail?: string
  meta: ReactNode
  uploadState?: NativeChatStagedUploadState
  action: NativeChatFileCardAction | null
  /** A card's picture of the file (an image, a PDF's first page), drawn above its name. */
  preview?: ReactNode
  /** The stored message whose host Find text counts a card's name. */
  findEntry?: string
}): React.JSX.Element {
  const row = variant === 'row'
  const uploadCtx = useContext(NativeChatComposerHostOfflineContext)
  const uploadFailed =
    uploadState?.status === 'failed' &&
    uploadState.retryable !== false &&
    !(uploadState.unreachable && uploadCtx?.hostOffline)
  const uploadActive = uploadState?.status === 'uploading'
  const body = (
    <>
      {row ? (
        <FileTypeIcon filePath={path} className="size-3.5 shrink-0" />
      ) : (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-chat-code-surface">
          {uploadFailed ? (
            <AlertCircle className="size-4 text-destructive" aria-hidden />
          ) : uploadActive ? (
            <NativeChatUploadProgressRing state={uploadState} size="sm" label={name} />
          ) : (
            <FileTypeIcon filePath={path} className="size-4" />
          )}
        </span>
      )}
      {row ? (
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          {/* The directory gives way first, then the name; meta stays whole at the end so counts align. */}
          <span className="min-w-0 truncate">
            <span className="text-chat-foreground">{name}</span>
            {detail ? <span className="ml-2">{detail}</span> : null}
          </span>
          <span className="ml-auto flex shrink-0 items-baseline gap-1 whitespace-nowrap">
            {meta}
          </span>
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-sm text-chat-foreground"
            data-native-chat-find-entry={findEntry}
          >
            {name}
          </span>
          <span className="truncate text-xs">{meta}</span>
        </span>
      )}
    </>
  )
  const content =
    preview && !row ? (
      <>
        <span className="block h-36 w-full overflow-hidden border-b border-chat-code-border bg-chat-code-surface">
          {preview}
        </span>
        <span className="flex min-w-0 items-center gap-2.5 px-2.5 py-2">{body}</span>
      </>
    ) : (
      body
    )
  const className = cn(
    'flex min-w-0 items-center text-left text-xs text-chat-foreground-faint',
    row
      ? 'h-6 flex-1 gap-2 rounded-md pl-1.5 pr-2'
      : // Never wider than its column, so a long name truncates instead of overflowing a narrow chat.
        cn(
          'max-w-[min(18rem,100%)] rounded-lg border',
          preview ? 'w-72 flex-col items-stretch overflow-hidden' : 'gap-2.5 px-2.5 py-2',
          uploadFailed ? 'border-destructive/70' : 'border-chat-code-border'
        )
  )
  if (!action) {
    const uploadProgress = uploadProgressPercent(uploadState)
    const title = uploadProgress !== undefined ? `${name} (${uploadProgress}%)` : hoverName
    return (
      <div className={className} aria-disabled title={title}>
        {content}
      </div>
    )
  }
  return (
    <button
      type="button"
      className={cn(
        className,
        'cursor-pointer hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
      title={action.tooltip}
      onClick={action.onOpen}
    >
      {/* Named by its action plus what it shows (name, folder, counts, type), not by a raw path. */}
      <span className="sr-only">{`${action.label}: `}</span>
      {content}
    </button>
  )
}

/** The uppercased extension (`MD`, `HTML`), or `FILE` when there is none. */
export function nativeChatFileType(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : 'FILE'
}
