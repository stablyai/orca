import { useEffect, useState, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { ChevronRight, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BreadcrumbButton } from '../../ui/breadcrumb-button'
import { Button } from '../../ui/button'

type SettingsHeaderProps = {
  navigationToggle?: ReactNode
  groupTitle?: string
  title: string
  checkoutTitle?: string
  subPageTitle?: string
  hostPicker?: ReactNode
  /** The pane scroller; the header's hairline shows only once it scrolls under the header. */
  scrollElement?: HTMLElement | null
  /** The root crumb: back to the top-level Settings overview. */
  onRoot?: () => void
  /** The group crumb: back to the section group overview (e.g. Project Settings). */
  onGroup?: () => void
  /** The middle crumb: back from a sub-page to its section. */
  onParent: () => void
  onClose: () => void
}

export function SettingsHeader({
  navigationToggle,
  groupTitle,
  title,
  checkoutTitle,
  subPageTitle,
  hostPicker,
  scrollElement,
  onRoot,
  onGroup,
  onParent,
  onClose
}: SettingsHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const scrolled = useIsScrolledPastTop(scrollElement)
  const closeLabel = t('settings.breadcrumb.close', 'Close settings')
  const rootLabel = t('settings.breadcrumb.settings', 'Settings')
  const separator = <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  return (
    <header
      className={cn(
        // A border and padding round differently at fractional zoom.
        '@container/header relative flex h-12 shrink-0 items-center gap-2 border-b border-transparent px-4 text-[13px] transition-colors',
        // Start the divider layer at 40px so it lands on a device pixel at 125%, 150% and 175% scale.
        'after:pointer-events-none after:absolute after:inset-x-0 after:top-10 after:h-2 after:border-b after:border-border after:transition-opacity after:will-change-[opacity]',
        navigationToggle && 'px-3',
        !scrolled && 'after:opacity-0'
      )}
    >
      {navigationToggle}
      <nav
        aria-label={t('settings.breadcrumb.label', 'Settings breadcrumb')}
        className="flex min-w-0 items-center gap-2"
      >
        <span
          className={cn(
            'flex shrink-0 items-center gap-2',
            (subPageTitle || groupTitle) && '@max-2xl/header:hidden'
          )}
        >
          {onRoot ? (
            <BreadcrumbButton onClick={onRoot}>{rootLabel}</BreadcrumbButton>
          ) : (
            <span className="text-muted-foreground">{rootLabel}</span>
          )}
          {separator}
        </span>
        {groupTitle ? (
          <span
            className={cn(
              'flex min-w-0 items-center gap-2',
              subPageTitle && '@max-3xl/header:hidden'
            )}
          >
            {onGroup ? (
              <BreadcrumbButton onClick={onGroup}>{groupTitle}</BreadcrumbButton>
            ) : (
              <span className="truncate text-muted-foreground">{groupTitle}</span>
            )}
            {separator}
          </span>
        ) : null}
        {checkoutTitle ? (
          <span className="flex min-w-0 items-center gap-2 @max-2xl/header:hidden">
            <span className="truncate text-muted-foreground">{title}</span>
            {separator}
          </span>
        ) : null}
        {subPageTitle ? (
          <>
            <BreadcrumbButton className="max-w-[50%]" onClick={onParent}>
              {checkoutTitle ?? title}
            </BreadcrumbButton>
            {separator}
          </>
        ) : null}
        <span aria-current="page" className="truncate font-medium">
          {subPageTitle ?? checkoutTitle ?? title}
        </span>
      </nav>
      <div className="ml-auto flex min-w-0 items-center gap-2">{hostPicker}</div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost-muted" size="icon-sm" onClick={onClose} aria-label={closeLabel}>
            <X />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{closeLabel}</TooltipContent>
      </Tooltip>
    </header>
  )
}

function useIsScrolledPastTop(element: HTMLElement | null | undefined): boolean {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    if (!element) {
      setScrolled(false)
      return
    }
    const update = (): void => setScrolled(element.scrollTop > 0)
    update()
    element.addEventListener('scroll', update, { passive: true })
    return () => element.removeEventListener('scroll', update)
  }, [element])
  return scrolled
}
