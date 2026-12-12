import { useEffect, useState, type ReactNode } from 'react'
import { PanelLeftOpen, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BreadcrumbButton } from '../../ui/breadcrumb-button'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useSettingsNavDrawer } from '../page/settings-nav-drawer-context'
import { skipTooltipOnShellFocus } from '../page/settings-shell-focus-guard'

type SettingsHeaderProps = {
  groupTitle?: string
  title: string
  subPageTitle?: string
  hostPicker?: ReactNode
  scrollElement?: HTMLElement | null
  onRoot?: () => void
  onGroup?: () => void
  /** The middle crumb: back from a sub-page to its section. Resolves true when it navigated. */
  onParent: () => Promise<boolean>
  onClose: () => void
}

export function SettingsHeader({
  groupTitle,
  title,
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
  const drawer = useSettingsNavDrawer()
  const { setToggleNode } = drawer
  const { compact } = drawer
  const navigationLabel = t('settings.navigation.toggle', 'Settings navigation')
  // Wide and compact alike: the crumb unmounts with the sub-page, so focus moves to the parent page.
  const goToParent = (): void => {
    const token = drawer.beginAction()
    void onParent().then((accepted) => {
      if (accepted) {
        drawer.requestFocus(drawer.pickChain(), { token })
      }
    })
  }
  return (
    <header
      className={cn(
        'flex h-12 shrink-0 items-center gap-3 border-b px-5 text-sm transition-colors',
        scrolled ? 'border-border' : 'border-transparent',
        // Compact: same inset as the content, and the scroller's gutter so the X meets the card edge.
        compact && 'scrollbar-sleek overflow-y-hidden px-4 [scrollbar-gutter:stable]'
      )}
    >
      {compact ? (
        <Tooltip>
          <TooltipTrigger asChild onFocus={skipTooltipOnShellFocus}>
            <Button
              ref={setToggleNode}
              variant="ghost"
              size="icon-sm"
              aria-label={navigationLabel}
              aria-expanded={drawer.open}
              aria-controls={drawer.drawerId}
              onClick={drawer.openDrawer}
            >
              <PanelLeftOpen className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{navigationLabel}</TooltipContent>
        </Tooltip>
      ) : null}
      <nav
        aria-label={t('settings.breadcrumb.label', 'Settings breadcrumb')}
        className="flex min-w-0 items-center gap-2"
      >
        {!compact && onRoot ? (
          <BreadcrumbButton onClick={onRoot}>
            {t('settings.breadcrumb.settings', 'Settings')}
          </BreadcrumbButton>
        ) : (
          <span className={cn('text-muted-foreground', compact && 'sr-only')}>
            {t('settings.breadcrumb.settings', 'Settings')}
          </span>
        )}
        <span aria-hidden="true" className={cn('text-muted-foreground', compact && 'hidden')}>
          /
        </span>
        {groupTitle && !compact ? (
          <>
            {onGroup ? (
              <BreadcrumbButton className="shrink-0" onClick={onGroup}>
                {groupTitle}
              </BreadcrumbButton>
            ) : (
              <span className="shrink-0 text-muted-foreground">{groupTitle}</span>
            )}
            <span aria-hidden="true" className="text-muted-foreground">
              /
            </span>
          </>
        ) : null}
        {subPageTitle ? (
          <>
            {/* Hidden as one unit below a 400px content column, where the page's back row takes over. */}
            <span
              data-settings-parent-crumb=""
              className={cn('flex items-center gap-2', compact && 'min-w-0 shrink-[100]')}
            >
              <BreadcrumbButton
                data-settings-parent-action="crumb"
                className={cn(compact && 'min-w-[4ch]')}
                onClick={goToParent}
              >
                {title}
              </BreadcrumbButton>
              <span aria-hidden="true" className="text-muted-foreground">
                /
              </span>
            </span>
            <span aria-current="page" className={cn('truncate', compact && 'min-w-0')}>
              {subPageTitle}
            </span>
          </>
        ) : (
          <span aria-current="page" className={cn('truncate', compact && 'min-w-0')}>
            {title}
          </span>
        )}
      </nav>
      {compact ? null : <div className="ml-auto min-w-0">{hostPicker}</div>}
      <Button
        variant="ghost"
        size="icon-sm"
        className={cn(compact && 'ml-auto shrink-0')}
        onClick={onClose}
        aria-label={t('settings.breadcrumb.close', 'Close settings')}
      >
        <X className="size-4" />
      </Button>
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
