import { useTranslate } from '@/i18n/use-translate'
import { SetupGuideProgressRing } from '../../setup-guide/SetupGuideProgressRing'
import type { SettingsSetupGuideProgress } from '../setup-guide/settings-setup-guide-progress'

export function SettingsSidebarSetupGuideRow({
  progress,
  activeSectionId,
  navItemClassName,
  onSelectSection
}: {
  progress: SettingsSetupGuideProgress
  activeSectionId: string
  navItemClassName: (isActive: boolean) => string
  onSelectSection: (sectionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const setupActive = activeSectionId === 'setup-guide'
  return (
    <button
      type="button"
      data-current={setupActive ? 'true' : undefined}
      aria-current={setupActive ? 'page' : undefined}
      aria-label={t(
        'auto.components.settings.SettingsSidebar.82db1b7de4',
        'Onboarding checklist, {{value0}} of {{value1}} done. Show setup guide.',
        { value0: progress.doneCount, value1: progress.total }
      )}
      onClick={() => onSelectSection('setup-guide')}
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
  )
}
