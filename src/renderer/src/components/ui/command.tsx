'use client'

import * as React from 'react'
import type { VariantProps } from 'class-variance-authority'
import { Command as CommandPrimitive } from 'cmdk'
import { SearchIcon } from 'lucide-react'
import * as DialogPrimitive from 'radix-ui/dialog'

import { usePortalContainer } from './portal-container-context'
import { useInsidePopover } from './popover-layer-context'
import { cn } from '@/lib/class-names'
import { handleOverlayCloseAutoFocus } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { getWheelScrollDeltaY } from '@/lib/wheel-scroll-delta'
import { OverlayFocusScope, useOverlayFocusScope } from './use-overlay-focus-scope'
import { useTranslate } from '@/i18n/use-translate'
import { handleImeOverlayEscape } from '@/lib/text-input/ime/ime-overlay-escape'
import { useImeTextFieldProps } from '@/lib/text-input/ime/ime-text-field'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { DialogOverlay } from '@/components/ui/dialog'
import { observeCommandPaletteScrollbarGutter } from './command-palette-gutter'
import {
  COMMAND_ITEM_BASE_CLASS,
  commandGroupVariants,
  commandInputVariants,
  commandItemVariants,
  commandSeparatorVariants,
  commandVariants
} from './command-list-variants'
import { nonLatinCmdkVimLetter } from './command-vim-keys'

export function Command({
  className,
  surface,
  density,
  vimBindings = true,
  onKeyDown,
  ...props
}: React.ComponentProps<typeof CommandPrimitive> & VariantProps<typeof commandVariants>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(commandVariants({ surface, density }), className)}
      vimBindings={vimBindings}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (!vimBindings || event.defaultPrevented || isImeCompositionKeyDown(event)) {
          return
        }
        const letter = nonLatinCmdkVimLetter(event)
        if (!letter) {
          return
        }
        event.preventDefault()
        // cmdk only reads Latin letters in `key`, so replay the press as the Ctrl+letter a Latin layout sends,
        // from the original target so text-field shortcut policies still see the focused input.
        event.target.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: letter,
            code: event.code,
            ctrlKey: true,
            repeat: event.repeat,
            bubbles: true,
            cancelable: true
          })
        )
      }}
      {...props}
    />
  )
}

export function CommandDialog({
  children,
  title,
  description,
  shouldFilter,
  onOpenAutoFocus,
  onCloseAutoFocus,
  contentClassName,
  overlayClassName,
  surface = 'default',
  commandProps,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root> & {
  title?: string
  description?: string
  shouldFilter?: boolean
  onOpenAutoFocus?: (e: Event) => void
  onCloseAutoFocus?: (e: Event) => void
  contentClassName?: string
  overlayClassName?: string
  /** `palette` is the larger full-search surface (worktree jump palette). */
  surface?: 'default' | 'palette'
  commandProps?: React.ComponentProps<typeof CommandPrimitive>
}) {
  const t = useTranslate()
  const insidePopover = useInsidePopover()
  const { ref: focusScopeRef, scope } = useOverlayFocusScope()
  const { className: commandClassName, ...commandRootProps } = commandProps ?? {}

  return (
    <DialogPrimitive.Root {...props}>
      {/* Radix needs the content ref on a direct portal child to wait for its exit animation. */}
      <OverlayFocusScope value={scope}>
        <DialogPrimitive.Portal container={usePortalContainer() ?? undefined}>
          <DialogOverlay data-command-dialog-surface={surface} className={overlayClassName} />
          <DialogPrimitive.Content
            data-slot="command-dialog-content"
            data-command-dialog-surface={surface}
            ref={focusScopeRef}
            // Match DialogContent’s surface/border/shadow recipe so the palette remains distinct in dark mode.
            className={cn(
              'fixed top-[20%] left-[50%] z-50 w-[660px] max-w-[90vw] translate-x-[-50%] rounded-lg border border-floating-border bg-dialog-surface text-foreground shadow-[0_20px_60px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.08)] outline-none dark:shadow-[0_24px_72px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.06)]',
              insidePopover && 'z-[65]',
              surface === 'palette'
                ? 'rounded-xl border-floating-border/70 shadow-[0_26px_84px_rgba(0,0,0,0.32)] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95'
                : 'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
              contentClassName
            )}
            onEscapeKeyDown={(event) => handleImeOverlayEscape(event)}
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={(event) => handleOverlayCloseAutoFocus(event, onCloseAutoFocus)}
          >
            <DialogPrimitive.Title className="sr-only">
              {title ?? t('auto.components.ui.command.paletteTitle', 'Command Palette')}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              {description ??
                t(
                  'auto.components.ui.command.paletteDescription',
                  'Search for a command to run...'
                )}
            </DialogPrimitive.Description>
            <Command
              shouldFilter={shouldFilter}
              className={cn(
                '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-3',
                commandClassName
              )}
              {...commandRootProps}
            >
              {children}
            </Command>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </OverlayFocusScope>
    </DialogPrimitive.Root>
  )
}

function withoutTrailingEllipsis(value: string | undefined): string | undefined {
  return value
    ?.trim()
    .replace(/(?:\.{3}|…)$/, '')
    .trimEnd()
}

export function CommandInput({
  className,
  variant,
  wrapperClassName,
  iconClassName,
  leading,
  trailing,
  truncatePlaceholder = false,
  ref,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
  variant?: VariantProps<typeof commandInputVariants>['variant'] | 'switcher'
  wrapperClassName?: string
  iconClassName?: string
  leading?: React.ReactNode
  trailing?: React.ReactNode
  truncatePlaceholder?: boolean
}) {
  const imeProps = useImeTextFieldProps<HTMLInputElement>(props)
  const placeholderHint = truncatePlaceholder ? props.placeholder : props['aria-placeholder']
  // Why: cmdk always points aria-labelledby at its own label, which is empty unless Command gets `label`.
  const accessibleName = props['aria-label'] ?? props.placeholder
  const repeatsName =
    withoutTrailingEllipsis(placeholderHint) === withoutTrailingEllipsis(accessibleName)
  const input = (
    <CommandPrimitive.Input
      ref={ref}
      data-slot="command-input"
      className={cn(
        'flex h-10 w-full rounded-md bg-transparent py-3 text-sm text-ellipsis outline-none placeholder:text-muted-foreground placeholder:text-ellipsis disabled:cursor-not-allowed disabled:opacity-50',
        variant === 'menu' && 'h-8 py-0 text-[13px]',
        (variant === 'pill' || variant === 'picker') && 'h-full py-0 text-[13px]',
        variant === 'switcher' &&
          'h-9 min-w-0 flex-1 rounded-none py-0 text-[13px] leading-[18.57px]',
        className
      )}
      {...props}
      {...imeProps}
      onKeyDown={(event) => {
        // Why: cmdk's root handler would preventDefault these and jump the list instead.
        if (isCommandInputCaretKey(event)) {
          event.stopPropagation()
        }
        imeProps.onKeyDown?.(event)
      }}
      placeholder={truncatePlaceholder ? undefined : props.placeholder}
      aria-label={accessibleName}
      aria-placeholder={repeatsName ? undefined : placeholderHint}
    />
  )
  return (
    <div
      className={cn(
        variant === 'switcher'
          ? 'flex h-[38px] shrink-0 items-center gap-2 border-b border-border bg-transparent px-[11px] py-0'
          : commandInputVariants({ variant }),
        wrapperClassName
      )}
      data-cmdk-input-wrapper=""
    >
      <SearchIcon
        className={cn(
          'mr-2 h-4 w-4 shrink-0 opacity-50',
          variant === 'menu' && 'hidden',
          variant === 'pill' && 'mr-2 size-3.5 text-muted-foreground opacity-70',
          variant === 'switcher' && 'mr-0 size-3.5 opacity-50',
          variant === 'palette' &&
            'mr-3 text-muted-foreground opacity-60 forced-colors:opacity-100',
          variant === 'picker' && 'size-3.5 text-muted-foreground opacity-100',
          iconClassName
        )}
      />
      {leading}
      {truncatePlaceholder ? (
        <div className="relative flex min-w-0 flex-1">
          {input}
          {props.value === '' && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center"
            >
              <span className="truncate text-sm text-muted-foreground">{props.placeholder}</span>
            </span>
          )}
        </div>
      ) : (
        input
      )}
      {trailing}
    </div>
  )
}

export function CommandList({
  className,
  animateHeight = false,
  variant = 'default',
  label,
  ref,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List> & {
  /** Glide to the filtered height (cmdk publishes it) instead of jumping. */
  animateHeight?: boolean
  /** `menu` is a list without a search field: it takes focus itself and its highlighted row shows that. */
  variant?: 'default' | 'palette' | 'menu'
}) {
  const t = useTranslate()
  const internalRef = React.useRef<HTMLDivElement>(null)

  // Radix dialog scroll-lock cancels wheel defaults on external portals; a non-passive list listener restores scrolling.
  React.useEffect(() => {
    const el = internalRef.current
    if (!el) {
      return
    }
    const onWheel = (e: WheelEvent): void => {
      if (el.scrollHeight <= el.clientHeight) {
        return
      }
      e.preventDefault()
      el.scrollTop += getWheelScrollDeltaY(e, el.clientHeight)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Mount-scoped (variant is static per instance) so cmdk's per-render composeRefs never rebuilds the observer.
  React.useLayoutEffect(() => {
    const el = variant === 'palette' ? internalRef.current : null
    return el ? (observeCommandPaletteScrollbarGutter(el) ?? undefined) : undefined
  }, [variant])

  const mergedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      internalRef.current = node
      if (typeof ref === 'function') {
        ref(node)
      } else if (ref) {
        ref.current = node
      }
    },
    [ref]
  )

  return (
    <CommandPrimitive.List
      ref={mergedRef}
      data-slot="command-list"
      label={label ?? t('auto.components.ui.command.suggestions', 'Suggestions')}
      className={cn(
        'max-h-[min(400px,60vh)] overflow-y-auto overflow-x-hidden scrollbar-sleek scroll-pb-4 scroll-pt-4',
        variant === 'palette' &&
          'px-2.5 pb-2.5 pt-2 scroll-pb-2.5 scroll-pt-2 [scrollbar-gutter:stable] [&_[cmdk-list-sizer]]:flow-root',
        variant === 'menu' && 'py-1 outline-none',
        animateHeight &&
          'h-[min(var(--cmdk-list-height),400px,60vh)] transition-[height] duration-150 ease-out motion-reduce:transition-none',
        className
      )}
      {...props}
    />
  )
}

export function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn('py-6 text-center text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export function CommandGroup({
  className,
  variant,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group> &
  VariantProps<typeof commandGroupVariants>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(commandGroupVariants({ variant }), className)}
      {...props}
    />
  )
}

export function CommandItem({
  className,
  selection,
  density,
  emphasis,
  shape,
  ref,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item> & VariantProps<typeof commandItemVariants>) {
  return (
    <CommandPrimitive.Item
      ref={ref}
      data-slot="command-item"
      className={cn(
        COMMAND_ITEM_BASE_CLASS,
        commandItemVariants({ selection, density, emphasis, shape }),
        className
      )}
      {...props}
    />
  )
}

type CommandOptionProps = Omit<React.ComponentProps<'div'>, 'onSelect'> &
  VariantProps<typeof commandItemVariants> & {
    selected: boolean
    /** Rendered as `data-value`, the identity automation reads from command rows. */
    value?: string
    disabled?: boolean
    onHighlight?: () => void
    onSelect?: () => void
  }

/** A listbox option cmdk never sees, for windowed lists that own selection; omitting `cmdk-item` keeps cmdk's DOM queries off it. */
export function CommandOption({
  className,
  selection,
  density,
  emphasis,
  shape,
  selected,
  value,
  disabled = false,
  onHighlight,
  onSelect,
  ...props
}: CommandOptionProps): React.JSX.Element {
  return (
    <div
      data-slot="command-item"
      data-value={value}
      role="option"
      aria-selected={selected}
      data-selected={selected}
      aria-disabled={disabled}
      data-disabled={disabled}
      // Like cmdk, moving over the already-highlighted option does no work.
      onPointerMove={disabled || selected ? undefined : onHighlight}
      onClick={disabled ? undefined : onSelect}
      className={cn(
        COMMAND_ITEM_BASE_CLASS,
        commandItemVariants({ selection, density, emphasis, shape }),
        className
      )}
      {...props}
    />
  )
}

export function CommandSeparator({
  className,
  variant,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator> &
  VariantProps<typeof commandSeparatorVariants>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn(commandSeparatorVariants({ variant }), className)}
      {...props}
    />
  )
}
