import { Folders } from 'lucide-react'
import { PROJECT_SETTINGS_SECTION_ID } from './settings-navigation-types'
import { useTranslate } from '@/i18n/use-translate'
import { SetupGuideProgressRing } from '../../setup-guide/SetupGuideProgressRing'
import type { SettingsSetupGuideProgress } from '../setup-guide/settings-setup-guide-progress'

export function SettingsSidebarFooter({
  pinnedPages,
  count,
  activeSectionId,
  progress,
  onSelect,
  onPreload,
  navItemClassName
}: {
  /** Pages pinned above Projects, such as Usage & accounts. */
  pinnedPages?: React.ReactNode
  count: number
  activeSectionId: string
  progress: SettingsSetupGuideProgress | null
  onSelect: (sectionId: string) => void
  onPreload?: (sectionId: string) => void
  navItemClassName: (active: boolean) => string
}): React.JSX.Element {
  const t = useTranslate()
  const projectsActive = activeSectionId === PROJECT_SETTINGS_SECTION_ID
  const setupActive = activeSectionId === 'setup-guide'
  return (
    <div className="flex shrink-0 flex-col gap-0.5 border-t border-worktree-sidebar-border px-3 py-2">
      {pinnedPages}
      <button
        type="button"
        aria-current={projectsActive ? 'page' : undefined}
        data-current={projectsActive ? 'true' : undefined}
        onPointerEnter={() => onPreload?.(PROJECT_SETTINGS_SECTION_ID)}
        onFocus={() => onPreload?.(PROJECT_SETTINGS_SECTION_ID)}
        onClick={() => onSelect(PROJECT_SETTINGS_SECTION_ID)}
        className={navItemClassName(projectsActive)}
      >
        <Folders className="size-4 shrink-0" />
        <span className="wrap-anywhere">
          {t('settings.breadcrumb.projectSettings', 'Project Settings')}
        </span>
        <span className="ml-auto text-xs tabular-nums text-worktree-sidebar-foreground/65">
          {count}
        </span>
      </button>
      {progress ? (
        <button
          type="button"
          data-current={setupActive ? 'true' : undefined}
          aria-current={setupActive ? 'page' : undefined}
          aria-label={t(
            'auto.components.settings.SettingsSidebar.82db1b7de4',
            'Onboarding checklist, {{value0}} of {{value1}} done. Show setup guide.',
            { value0: progress.doneCount, value1: progress.total }
          )}
          onClick={() => onSelect('setup-guide')}
          className={navItemClassName(setupActive)}
        >
          <SetupGuideProgressRing
            done={progress.doneCount}
            total={progress.total}
            sizeClassName="size-4"
            tooltipLabel={t(
              'auto.components.settings.SettingsSidebar.progressComplete',
              '{{value0}}/{{value1}} complete',
              { value0: progress.doneCount, value1: progress.total }
            )}
          />
          <span className="min-w-0 flex-1 wrap-anywhere text-[13px] leading-5">
            {t('auto.components.settings.SettingsSidebar.6503182299', 'Onboarding checklist')}
          </span>
          <span className="text-xs tabular-nums text-worktree-sidebar-foreground/65">
            {progress.doneCount}/{progress.total}
          </span>
        </button>
      ) : null}
    </div>
  )
}
