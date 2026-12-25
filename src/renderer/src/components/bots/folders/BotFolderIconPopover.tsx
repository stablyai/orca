import { useRef, useState } from 'react'
import { Pencil } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotFolderIconPicker } from './BotFolderIconPicker'
import { FolderGlyph, folderTint } from './BotFolderMenu'

/** A new folder's icon: the New bot picture tile and pencil, with the picker in a popover. */
export function BotFolderIconPopover({
  nameRef,
  ...props
}: React.ComponentProps<typeof BotFolderIconPicker> & {
  nameRef: React.RefObject<HTMLInputElement | null>
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const outside = useRef(false)
  const label = t('bots.folders.icon', 'Change icon')
  const { icon, color } = props.appearance
  const fillsTile = typeof icon !== 'string' && icon.type !== 'emoji'
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (props.loading) {
          return
        }
        if (next) {
          outside.current = false
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={props.loading}
          className="group/icon relative size-16 shrink-0 cursor-pointer rounded-[18px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <span
            className={cn(
              'flex size-full items-center justify-center overflow-hidden rounded-[inherit] transition-[filter] group-hover/icon:brightness-95',
              !fillsTile && 'bg-foreground/[0.06]'
            )}
            style={typeof icon === 'string' ? folderTint(color) : undefined}
          >
            <FolderGlyph
              folder={props.appearance}
              className={fillsTile ? 'size-16' : 'size-7 text-4xl'}
            />
          </span>
          <span
            aria-hidden
            className="absolute -right-1.5 -bottom-1.5 flex size-[22px] items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-[0_0_0_2px_var(--dialog-surface)] transition-colors group-hover/icon:text-foreground group-aria-expanded/icon:text-foreground"
          >
            <Pencil className="size-3" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        align="start"
        sideOffset={12}
        collisionPadding={16}
        tone="panel"
        wheelScroll
        onEscapeKeyDown={(event) => {
          if (props.loading) {
            event.preventDefault()
          }
        }}
        onInteractOutside={(event) => {
          if (props.loading) {
            event.preventDefault()
          } else {
            outside.current = true
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (!outside.current) {
            nameRef.current?.focus()
          }
          outside.current = false
        }}
        // The picker's scrollbar sits in this 20px padding.
        className="w-[min(24rem,var(--radix-popover-content-available-width))]"
      >
        <div className="p-5">
          <BotFolderIconPicker {...props} />
        </div>
      </PopoverContent>
    </Popover>
  )
}
