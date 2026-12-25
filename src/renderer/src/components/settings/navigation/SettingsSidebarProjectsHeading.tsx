import { Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { PROJECT_SETTINGS_SECTION_ID } from './settings-navigation-types'

/** The Projects label, its count, and the button to the settings every project shares. */
export function SettingsSidebarProjectsHeading({
  count,
  activeSectionId,
  onSelectSection,
  onPreloadSection
}: {
  count: number
  activeSectionId: string
  onSelectSection: (sectionId: string) => void
  onPreloadSection?: (sectionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isActive = activeSectionId === PROJECT_SETTINGS_SECTION_ID
  const label = t('settings.breadcrumb.projectSettings', 'Project Settings')
  const preload = (): void => onPreloadSection?.(PROJECT_SETTINGS_SECTION_ID)
  return (
    <div className="flex min-h-6 items-center gap-1.5 ps-3 text-xs font-medium text-worktree-sidebar-foreground/65">
      <p>{t('auto.components.settings.SettingsSidebar.5c9669ff9c', 'Projects')}</p>
      {count > 0 ? (
        <span className="font-normal tabular-nums text-worktree-sidebar-foreground/50">
          {count}
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="muted-field-icon"
            size="icon-xs"
            className="ml-auto"
            aria-label={label}
            aria-current={isActive ? 'page' : undefined}
            data-active={isActive}
            data-current={isActive ? 'true' : undefined}
            onPointerEnter={preload}
            onFocus={preload}
            onClick={() => onSelectSection(PROJECT_SETTINGS_SECTION_ID)}
          >
            <Settings2 className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
