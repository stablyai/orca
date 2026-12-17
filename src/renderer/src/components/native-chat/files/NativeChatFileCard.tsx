import { createContext, useContext, type MouseEvent, type ReactNode } from 'react'
import { AlertCircle } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'
import {
  uploadProgressPercent,
  type NativeChatStagedUploadState
} from '../drafts/native-chat-staged-uploads'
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
 * One file a chat message carries: a type badge, its name and a meta line; clicking opens it. `row` is the
 * dense turn-summary line; `card` is the two-line attachment card. Without an action it is inert.
 */
export function NativeChatFileCard({
  variant,
  path,
  name,
  detail,
  meta,
  uploadState,
  action
}: {
  variant: 'row' | 'card'
  path: string
  name: string
  /** The directory shown after the name in a row. */
  detail?: string
  meta: ReactNode
  uploadState?: NativeChatStagedUploadState
  action: NativeChatFileCardAction | null
}): React.JSX.Element {
  const row = variant === 'row'
  const uploadCtx = useContext(NativeChatComposerHostOfflineContext)
  const uploadFailed =
    uploadState?.status === 'failed' &&
    uploadState.retryable !== false &&
    !(uploadState.unreachable && uploadCtx?.hostOffline)
  const uploadActive = uploadState?.status === 'uploading'
  const content = (
    <>
      <span
        className={cn(
          'flex shrink-0 items-center justify-center bg-chat-code-surface',
          row
            ? 'size-5 rounded'
            : 'size-8 rounded-md @max-[18rem]/native-chat-scroll:row-start-2 @max-[18rem]/native-chat-scroll:size-4'
        )}
      >
        {uploadFailed ? (
          <AlertCircle
            className={cn(row ? 'size-3.5' : 'size-4', 'text-destructive')}
            aria-hidden
          />
        ) : uploadActive ? (
          <NativeChatUploadProgressRing state={uploadState} size="sm" label={name} />
        ) : (
          <FileTypeIcon filePath={path} className={row ? 'size-3.5' : 'size-4'} />
        )}
      </span>
      {row ? (
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          {/* The directory gives way first, then the name; meta always stays whole. */}
          <span className="min-w-0 truncate font-mono text-chat-foreground">{name}</span>
          <span className="min-w-0 flex-1 truncate text-right font-mono">{detail}</span>
          <span className="flex shrink-0 items-baseline gap-1 whitespace-nowrap">{meta}</span>
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col @max-[18rem]/native-chat-scroll:contents">
          <span className="truncate text-sm text-chat-foreground @max-[18rem]/native-chat-scroll:col-span-2 @max-[18rem]/native-chat-scroll:text-xs">
            {name}
          </span>
          <span className="truncate text-xs">{meta}</span>
        </span>
      )}
    </>
  )
  const className = cn(
    'flex min-w-0 items-center text-left text-xs text-chat-foreground-faint',
    row
      ? 'h-6 flex-1 gap-2 rounded-md pl-1.5 pr-2'
      : // Never wider than its column, so a long name truncates instead of overflowing a narrow chat.
        cn(
          'max-w-[min(18rem,100%)] gap-2.5 rounded-lg border px-2.5 py-2',
          '@max-[18rem]/native-chat-scroll:grid @max-[18rem]/native-chat-scroll:grid-cols-[auto_minmax(0,1fr)] @max-[18rem]/native-chat-scroll:gap-1 @max-[18rem]/native-chat-scroll:p-1.5 @max-[18rem]/native-chat-scroll:not-first:mt-1.5',
          uploadFailed ? 'border-destructive/70' : 'border-chat-code-border'
        )
  )
  if (!action) {
    const uploadProgress = uploadProgressPercent(uploadState)
    const title = uploadProgress !== undefined ? `${name} (${uploadProgress}%)` : name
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
