import { useRef, useState, type ReactNode } from 'react'
import { useDraggable } from '@dnd-kit/core'
import { Pin, PinOff, Settings } from 'lucide-react'
import { formatKeybinding } from '#shared/keybindings/formatting'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import { MiddleEllipsisLabel } from '../run-target/MiddleEllipsisLabel'
import { ProjectOptionMark } from './ProjectComboboxRow'
import { StartPageProjectPin } from './StartPageProjectPin'
import { translateProjectOptionDetail } from './project-combobox-localized-copy'
import type { ChipDragPreview } from './use-project-chip-drag'
import { PROJECT_ROW_ITEM } from './project-row-animation'
import { PROJECT_PIN_KEYBINDING } from './use-project-pins'

export function StartPageProjectChip({
  option,
  current,
  pinned,
  disabled,
  stacked,
  draggable,
  preview,
  shortcut,
  badge,
  onChoose,
  onTogglePin,
  onManage
}: {
  option: NewWorkspaceProjectOption
  current: boolean
  pinned: boolean
  disabled: boolean
  stacked: boolean
  draggable: boolean
  preview: ChipDragPreview | null
  shortcut: ReactNode
  badge: ReactNode
  onChoose: () => void
  onTogglePin: () => void
  onManage?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { setNodeRef, listeners, transform } = useDraggable({
    id: option.id,
    disabled: disabled || !draggable
  })
  const [tooltipOpen, setTooltipOpen] = useState(false)
  // A press, and any drag it starts, keeps the tooltip away until the pointer leaves.
  const pressedRef = useRef(false)
  const dragged = preview?.id === option.id ? preview : null
  const loose = dragged && !dragged.inPins
  const offset = preview?.offsets[option.id]
  const dropLabel = !dragged
    ? null
    : dragged.inPins
      ? !dragged.wasPinned && t('startPage.dropToPin', 'Drop to pin')
      : dragged.wasPinned
        ? t('startPage.dropToUnpin', 'Drop to unpin')
        : t('startPage.dragToPin', 'Drag to the front to pin')
  const translate =
    dragged && transform
      ? `translate(${transform.x}px, ${transform.y}px)`
      : offset
        ? `translateX(${offset}px)`
        : undefined
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={disabled}>
        <div
          ref={setNodeRef}
          {...{ [PROJECT_ROW_ITEM]: option.id }}
          {...listeners}
          onPointerDownCapture={() => {
            pressedRef.current = true
          }}
          onPointerLeave={() => {
            pressedRef.current = false
          }}
          style={{ transform: translate }}
          className={cn(
            'group/chip relative flex min-w-0 touch-pan-y rounded-md select-none',
            stacked ? 'shrink' : 'max-w-48 shrink',
            preview &&
              !dragged &&
              'transition-transform duration-200 motion-reduce:transition-none',
            dragged && 'z-20 cursor-grabbing bg-chat-canvas shadow-floating'
          )}
        >
          <Tooltip
            open={tooltipOpen && !preview}
            onOpenChange={(open) => setTooltipOpen(open && !pressedRef.current)}
          >
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={loose ? 'choice-toggle-quiet' : 'choice-toggle'}
                size="choice"
                aria-pressed={current && !loose}
                aria-label={option.displayName}
                aria-keyshortcuts="Alt+P"
                onClick={onChoose}
                className="min-w-0 shrink"
              >
                <ProjectOptionMark option={option} />
                <span className="relative min-w-0 flex-auto truncate">
                  <span aria-hidden="true" className="invisible">
                    {option.displayName}
                  </span>
                  <span className="absolute inset-0 flex">
                    <MiddleEllipsisLabel text={option.displayName} />
                  </span>
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side={stacked ? 'bottom' : 'top'} className="max-w-96 break-all">
              <div className="flex items-center gap-2 font-medium">
                {option.displayName}
                {shortcut}
              </div>
              {translateProjectOptionDetail(option.detail)}
            </TooltipContent>
          </Tooltip>
          {loose ? (
            <span className="pointer-events-none absolute inset-0 rounded-md border border-dashed border-ring" />
          ) : null}
          {preview && !dragged ? null : (
            <StartPageProjectPin
              pinned={pinned}
              dropsInPins={dragged && dragged.inPins}
              onToggle={onTogglePin}
            />
          )}
          {badge}
          {dropLabel ? (
            <span
              role="status"
              className="pointer-events-none absolute bottom-full left-1/2 mb-3 -translate-x-1/2 rounded-md bg-foreground px-3 py-1.5 text-xs whitespace-nowrap text-background"
            >
              {dropLabel}
            </span>
          ) : null}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onTogglePin}>
          {pinned ? <PinOff /> : <Pin />}
          {pinned
            ? t('startPage.unpinProject', 'Unpin project')
            : t('startPage.pinProject', 'Pin project')}
          <ContextMenuShortcut>
            {formatKeybinding(PROJECT_PIN_KEYBINDING, getShortcutPlatform()).join(
              getShortcutPlatform() === 'darwin' ? '' : '+'
            )}
          </ContextMenuShortcut>
        </ContextMenuItem>
        {onManage ? (
          <ContextMenuItem onSelect={onManage}>
            <Settings />
            {t('startPage.manageProject', 'Manage project')}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}
