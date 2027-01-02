import { createContext, useContext, useState, type MouseEvent, type ReactNode } from 'react'
import { AlertCircle } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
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
 * One file a chat message carries: a type icon, its name and any meta; clicking opens it. `row` is the
 * dense turn-summary line; `card` is the attachment card. Without an action it is inert.
 */
export function NativeChatFileCard({
  variant,
  path,
  name,
  hoverName = name,
  detail,
  meta,
  uploadState,
  action
}: {
  variant: 'row' | 'card'
  path: string
  name: string
  /** What hovering an inert card, or the name of an uploading one, shows. */
  hoverName?: string
  /** The directory shown after the name in a row. */
  detail?: string
  meta?: ReactNode
  uploadState?: NativeChatStagedUploadState
  action: NativeChatFileCardAction | null
}): React.JSX.Element {
  const row = variant === 'row'
  const uploadCtx = useContext(NativeChatComposerHostOfflineContext)
  const uploadFailed =
    uploadState?.status === 'failed' &&
    uploadState.retryable !== false &&
    !(uploadState.unreachable && uploadCtx?.hostOffline)
  const uploading = uploadState?.status === 'uploading' ? uploadState : null
  const percent = `${uploadProgressPercent(uploadState)}%`
  // Keyed by upload, so a finished one's tooltip can't reopen on the next.
  const [percentShownFor, setPercentShownFor] = useState<string | null>(null)
  const showPercent = (shown: boolean): void =>
    setPercentShownFor(shown && uploading ? uploading.requestId : null)
  const iconBox = (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-chat-code-surface">
      {uploadFailed ? (
        <AlertCircle className="size-4 text-destructive" aria-hidden />
      ) : uploading ? (
        <NativeChatUploadProgressRing state={uploading} size="sm" label={`${name} (${percent})`} />
      ) : (
        <FileTypeIcon filePath={path} className="size-4" />
      )}
    </span>
  )
  const content = (
    <>
      {row ? (
        <FileTypeIcon filePath={path} className="size-3.5 shrink-0" />
      ) : uploading ? (
        <Tooltip open={percentShownFor === uploading.requestId} onOpenChange={showPercent}>
          <TooltipTrigger asChild>{iconBox}</TooltipTrigger>
          <TooltipContent side="left">{percent}</TooltipContent>
        </Tooltip>
      ) : (
        iconBox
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
            title={uploading ? hoverName : undefined}
          >
            {name}
          </span>
          {meta ? <span className="truncate text-xs">{meta}</span> : null}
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
          uploadFailed ? 'border-destructive/70' : 'border-chat-code-border'
        )
  )
  if (!action) {
    return (
      <div className={className} aria-disabled title={uploading ? undefined : hoverName}>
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
      title={uploading ? undefined : action.tooltip}
      onFocus={() => showPercent(isKeyboardOrVirtualFocus())}
      onBlur={() => showPercent(false)}
      onClick={action.onOpen}
    >
      {/* Named by its action plus what it shows (name, folder, counts, type), not by a raw path. */}
      <span className="sr-only">{`${action.label}: `}</span>
      {content}
    </button>
  )
}
