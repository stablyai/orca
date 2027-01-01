// @protected-copy scope=file
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { ButtonGroup } from '../../../ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import { runWithFinally } from '@/lib/run-with-finally'
import { errorMessage } from '#shared/errors/error-message'

// Sonner hides toasts through collapsed stacking or its visible-toast limit.
function isHiddenInToastStack(toastElement: Element): boolean {
  return (
    toastElement.getAttribute('data-visible') === 'false' ||
    (toastElement.getAttribute('data-expanded') === 'false' &&
      toastElement.getAttribute('data-front') === 'false')
  )
}

export function WorktreeForceDeleteButton({
  toastId,
  onForceDelete,
  onAlwaysForceDelete,
  onSavingChange,
  size = 'sm',
  soft = false,
  disabled = false,
  buttonRef,
  menuSide,
  menuAlign = 'end',
  moreActionsLabel,
  alwaysForceDeleteLabel,
  alwaysForceDeleteDescription,
  children
}: {
  toastId?: string
  onForceDelete: () => void
  onAlwaysForceDelete?: () => Promise<void>
  onSavingChange?: (saving: boolean) => void
  size?: 'sm' | 'default'
  /** Tinted and compact, for the failure card. */
  soft?: boolean
  disabled?: boolean
  buttonRef?: Ref<HTMLButtonElement>
  menuSide?: 'top' | 'bottom'
  menuAlign?: 'start' | 'end'
  moreActionsLabel?: string
  alwaysForceDeleteLabel?: string
  alwaysForceDeleteDescription?: string
  children?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [isSaving, setIsSaving] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuAlignOffset, setMenuAlignOffset] = useState(0)
  const groupRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const isToastHidden = (): boolean => {
    const toastElement = groupRef.current?.closest('[data-sonner-toast]')
    return toastElement ? isHiddenInToastStack(toastElement) : false
  }
  useEffect(() => {
    const toastElement = menuOpen ? groupRef.current?.closest('[data-sonner-toast]') : null
    if (!toastElement) {
      return
    }
    // Close portaled menus when Sonner hides their owning toast.
    const observer = new MutationObserver(() => {
      if (isHiddenInToastStack(toastElement)) {
        setMenuOpen(false)
      }
    })
    observer.observe(toastElement, {
      attributeFilter: ['data-expanded', 'data-front', 'data-visible']
    })
    return () => observer.disconnect()
  }, [menuOpen])
  const forceDelete = (): void => {
    if (toastId) {
      toast.dismiss(toastId)
    }
    onForceDelete()
  }
  const alwaysForceDelete = async (): Promise<void> => {
    if (!onAlwaysForceDelete) {
      return
    }
    setIsSaving(true)
    onSavingChange?.(true)
    const saved = await runWithFinally(
      async () => {
        try {
          await onAlwaysForceDelete()
          return true
        } catch (error) {
          toast.error(
            t('workspaceDeletion.preferenceSaveFailed', 'Could not save deletion preference'),
            { description: errorMessage(error) }
          )
          return false
        }
      },
      () => {
        setIsSaving(false)
        onSavingChange?.(false)
      }
    )
    if (saved) {
      forceDelete()
    }
  }

  return (
    <DropdownMenu
      modal={false}
      open={menuOpen}
      onOpenChange={(open) => {
        // Hidden toast chevrons can still take keys; forbid opening detached-looking menus.
        if (!open || !isToastHidden()) {
          if (open && menuAlign === 'start' && groupRef.current && triggerRef.current) {
            setMenuAlignOffset(
              Math.round(
                groupRef.current.getBoundingClientRect().left -
                  triggerRef.current.getBoundingClientRect().left
              )
            )
          }
          setMenuOpen(open)
        }
      }}
    >
      <ButtonGroup
        ref={groupRef}
        className={cn('max-w-full', soft && 'gap-px')}
        onBlur={(event) => {
          if (
            event.relatedTarget instanceof HTMLElement &&
            event.relatedTarget.closest('[data-radix-menu-content]')
          ) {
            event.stopPropagation()
          }
        }}
      >
        <Button
          ref={buttonRef}
          type="button"
          variant={soft ? 'destructive-soft' : 'destructive'}
          size={soft ? 'toolbar' : size}
          disabled={disabled || isSaving}
          className="min-w-0 shrink"
          onClick={forceDelete}
        >
          {children ?? t('auto.components.sidebar.delete.worktree.flow.2b20ce87b3', 'Force Delete')}
        </Button>
        {onAlwaysForceDelete ? (
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant={soft ? 'destructive-soft' : 'destructive'}
              size={soft ? 'icon-toolbar' : size === 'sm' ? 'icon-sm' : 'icon'}
              disabled={disabled || isSaving}
              aria-label={
                moreActionsLabel ?? t('workspaceDeletion.moreActions', 'More force delete options')
              }
            >
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        ) : null}
      </ButtonGroup>
      {onAlwaysForceDelete ? (
        <DropdownMenuContent
          align={menuAlign}
          alignOffset={menuAlign === 'start' ? menuAlignOffset : 0}
          side={menuSide}
          // Sonner restores toast focus on blur; the portaled menu owns its focus.
          onFocus={(event) => event.stopPropagation()}
          onBlur={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            // Do not restore keyboard focus to an invisible toast control.
            if (isToastHidden()) {
              event.preventDefault()
            }
          }}
        >
          <DropdownMenuItem
            variant="destructive"
            className="max-w-72 whitespace-normal"
            onSelect={() => {
              void alwaysForceDelete()
            }}
          >
            <div className="flex min-w-0 flex-col gap-1">
              <span>
                {alwaysForceDeleteLabel ??
                  t('workspaceDeletion.alwaysForceDelete', 'Always force delete')}
              </span>
              <span className="text-xs text-muted-foreground">
                {alwaysForceDeleteDescription ??
                  t(
                    'workspaceDeletion.alwaysForceDeleteDescription',
                    'Applies to all future workspace deletions.'
                  )}
              </span>
            </div>
          </DropdownMenuItem>
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  )
}
