import type { ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useSettingsNavDrawer } from '../page/settings-nav-drawer-context'
import { skipTooltipOnShellFocus } from '../page/settings-shell-focus-guard'

/**
 * Compact parent route on a sub-page: "‹ {parent}" at the top of the page. Shown only below a 400px
 * content column (CSS keyed on the shell's `data-parent-narrow`); the header crumb takes over above it.
 */
export function SettingsCompactBackRow({
  parentTitle,
  onParent
}: {
  parentTitle: string
  onParent: () => Promise<boolean>
}): React.JSX.Element | null {
  const t = useTranslate()
  const drawer = useSettingsNavDrawer()
  // Entry scroll and focus belong to the shell, keyed on the sub-page itself, so remounts never reset them.
  if (!drawer.compact) {
    return null
  }
  const label = t('settings.navigation.backToParent', 'Back to {{value0}}', {
    value0: parentTitle
  })
  return (
    <div data-settings-back-row="" className="flex min-w-0">
      <Tooltip>
        <TooltipTrigger asChild onFocus={skipTooltipOnShellFocus}>
          <Button
            variant="link-muted"
            size="inline"
            data-settings-parent-action="row"
            aria-label={label}
            onClick={() => {
              const token = drawer.beginAction()
              void onParent().then((accepted) => {
                if (accepted) {
                  drawer.requestFocus(drawer.pickChain(), { token })
                }
              })
            }}
            className="h-7 min-w-0 max-w-full self-start"
          >
            <ChevronLeft className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{parentTitle}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </div>
  )
}

/** Compact host choice: the first page row (after Back), scrolling with the pane instead of the header. */
export function SettingsCompactHostRow({
  children
}: {
  children: ReactNode
}): React.JSX.Element | null {
  const drawer = useSettingsNavDrawer()
  if (!drawer.compact) {
    return null
  }
  return <div className="flex min-w-0 [&_button]:max-w-full">{children}</div>
}
