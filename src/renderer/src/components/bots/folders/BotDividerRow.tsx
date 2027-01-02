import { useContext, useEffect, useRef, useState, type PointerEventHandler } from 'react'
import { ArrowDown, ArrowUp, Ellipsis, Pencil, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { FolderMenuContext } from './BotFolderMenu'
import { saveFolders } from './bot-folder-storage'
import {
  BOT_DIVIDER_LABEL_MAX_LENGTH,
  deleteBotDivider,
  moveToFolder,
  renameBotDivider,
  type DividerRow
} from './bot-sidebar-folders'

function DividerActions({
  row,
  context = false,
  onEditLabel
}: {
  row: DividerRow
  context?: boolean
  onEditLabel: () => void
}) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  if (!menu) {
    return null
  }
  const { divider } = row
  const { pins, manualOrder } = menu
  const rootIds = menu.rootIds.filter((id) => !pins?.own?.has(id))
  const index = rootIds.indexOf(row.id)
  const shift = (step: number) => {
    const target = rootIds[index + step]
    if (target) {
      void saveFolders((layout) =>
        moveToFolder(
          layout,
          [row.id],
          { folder: null, relativeTo: target, after: step > 0 },
          manualOrder
        )
      )
    }
  }
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      <Item onSelect={onEditLabel}>
        <Pencil />
        {divider.label
          ? t('bots.dividers.editLabel', 'Edit label')
          : t('bots.dividers.addLabel', 'Add label')}
      </Item>
      {divider.label ? (
        <Item
          onSelect={() => {
            void saveFolders((layout) => renameBotDivider(layout, divider.id, ''))
          }}
        >
          <X />
          {t('bots.dividers.removeLabel', 'Remove label')}
        </Item>
      ) : null}
      <Separator />
      <Item disabled={index <= 0} onSelect={() => shift(-1)}>
        <ArrowUp />
        {t('bots.folders.up', 'Move up')}
      </Item>
      <Item disabled={index === -1 || index >= rootIds.length - 1} onSelect={() => shift(1)}>
        <ArrowDown />
        {t('bots.folders.down', 'Move down')}
      </Item>
      <Separator />
      <Item
        variant="destructive"
        onSelect={() => {
          void saveFolders((layout) => deleteBotDivider(layout, divider.id))
        }}
      >
        <Trash2 />
        {t('bots.dividers.delete', 'Delete divider')}
      </Item>
    </>
  )
}

export function BotDividerRow({
  row,
  onPointerDown,
  dragging
}: {
  row: DividerRow
  onPointerDown?: PointerEventHandler<HTMLElement>
  dragging: boolean
}) {
  const t = useTranslate()
  const { divider } = row
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(divider.label ?? '')
  const [menuOpen, setMenuOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const optionsButtonRef = useRef<HTMLButtonElement>(null)
  const restoreFocusFrameRef = useRef<number | undefined>(undefined)
  const committedRef = useRef(false)
  const focusAfterMenuCloseRef = useRef(false)

  useEffect(() => {
    if (!editing) {
      return
    }
    const input = inputRef.current
    if (input) {
      input.focus({ preventScroll: true })
      input.select()
    }
  }, [editing])

  useEffect(
    () => () => {
      if (restoreFocusFrameRef.current !== undefined) {
        cancelAnimationFrame(restoreFocusFrameRef.current)
      }
    },
    []
  )

  const focusOptionsButton = () => {
    if (restoreFocusFrameRef.current !== undefined) {
      cancelAnimationFrame(restoreFocusFrameRef.current)
    }
    restoreFocusFrameRef.current = requestAnimationFrame(() => {
      restoreFocusFrameRef.current = undefined
      optionsButtonRef.current?.focus({ preventScroll: true })
    })
  }

  const beginEdit = (fromMenu: boolean) => {
    committedRef.current = false
    focusAfterMenuCloseRef.current = fromMenu
    setDraft(divider.label ?? '')
    setEditing(true)
  }

  const commitEdit = (restoreFocus = false) => {
    if (committedRef.current) {
      return
    }
    committedRef.current = true
    const nextLabel = draft
    setEditing(false)
    if (restoreFocus) {
      focusOptionsButton()
    }
    void saveFolders((layout) => renameBotDivider(layout, divider.id, nextLabel))
  }

  const cancelEdit = () => {
    committedRef.current = true
    setEditing(false)
    focusOptionsButton()
  }

  const handleMenuCloseAutoFocus = (event: Event) => {
    if (!focusAfterMenuCloseRef.current) {
      return
    }
    focusAfterMenuCloseRef.current = false
    event.preventDefault()
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (input) {
        input.focus({ preventScroll: true })
        input.select()
      }
    })
  }

  const optionsLabel = divider.label
    ? t('bots.dividers.optionsNamed', 'Options for {{label}} divider', { label: divider.label })
    : t('bots.dividers.options', 'Divider options')

  return (
    <div
      data-bot-divider={divider.id}
      className={cn('group/divider relative rounded-md', dragging && 'opacity-50')}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            role={editing ? undefined : 'separator'}
            aria-label={
              editing
                ? undefined
                : (divider.label ?? t('bots.dividers.separatorAria', 'Bot group divider'))
            }
            data-bot-divider-bar=""
            data-project-group-header-drag-handle={onPointerDown && !editing ? '' : undefined}
            onPointerDown={editing ? undefined : onPointerDown}
            onDoubleClick={(event) => {
              if (!editing) {
                event.stopPropagation()
                beginEdit(false)
              }
            }}
            className={cn(
              'relative flex h-6 w-full items-center gap-2 rounded-md px-2.5',
              !editing && 'worktree-sidebar-card-hover'
            )}
          >
            {editing ? (
              <ImeInput
                ref={inputRef}
                dir="auto"
                value={draft}
                aria-label={t('bots.dividers.labelAria', 'Divider label')}
                placeholder={t('bots.dividers.labelPlaceholder', 'Optional label')}
                maxLength={BOT_DIVIDER_LABEL_MAX_LENGTH}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => commitEdit(false)}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.stopPropagation()
                    commitEdit(true)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    cancelEdit()
                  }
                }}
                className="h-5 min-w-0 flex-1 rounded-sm border border-worktree-sidebar-border bg-input px-1.5 text-2xs font-medium text-foreground placeholder:text-muted-foreground/70 outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
              />
            ) : (
              <>
                {divider.label ? (
                  <span className="max-w-[75%] min-w-0 truncate text-2xs font-medium text-muted-foreground select-none">
                    {divider.label}
                  </span>
                ) : null}
                <span
                  aria-hidden="true"
                  className="h-px min-w-3 flex-1 bg-worktree-sidebar-section-divider"
                />
                <div
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                  className={cn(
                    'absolute right-1 flex items-center rounded-sm bg-worktree-sidebar/90 transition-opacity in-data-[worktree-sidebar-drag-preview]:hidden',
                    menuOpen
                      ? 'opacity-100'
                      : 'opacity-0 group-hover/divider:opacity-100 group-focus-within/divider:opacity-100'
                  )}
                >
                  <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        ref={optionsButtonRef}
                        variant="ghost-muted"
                        size="icon-xs"
                        aria-label={optionsLabel}
                      >
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" onCloseAutoFocus={handleMenuCloseAutoFocus}>
                      <DividerActions row={row} onEditLabel={() => beginEdit(true)} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={handleMenuCloseAutoFocus}>
          <DividerActions row={row} context onEditLabel={() => beginEdit(true)} />
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
}
