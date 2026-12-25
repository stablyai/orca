import { Suspense, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import { AdvancedPane } from '../advanced/AdvancedPane'
import { ExperimentalPane } from '../advanced/ExperimentalPane'
import { PluginsSettingsSection } from '../../plugins/list/PluginsSettingsSection'
import { Collapse } from '@/components/ui/collapse'
import { SettingsNavigationRow } from '../form-controls/SettingsNavigationRow'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import { SettingsSection } from '../section-layout/SettingsSection'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'

const DevToolsPane = import.meta.env.DEV
  ? lazyWithRetry(
      () => import('../advanced/DevToolsPane').then((module) => ({ default: module.DevToolsPane })),
      {
        reloadKey: 'settings-dev-tools-pane',
        canRecover: () => useAppStore.getState().activeView === 'settings'
      }
    )
  : null

function AdvancedSettingsDisclosure({
  title,
  description,
  searching,
  children
}: {
  title: string
  description: string
  searching: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useSettingsTargetReveal<HTMLDivElement>(() => setOpen(true))
  return (
    <div ref={ref}>
      {searching ? null : (
        <SettingsGroup>
          <SettingsNavigationRow
            title={title}
            description={description}
            expanded={open}
            onClick={() => setOpen(!open)}
          />
        </SettingsGroup>
      )}
      <Collapse open={open || searching} keepMounted>
        <div className={searching ? undefined : 'pt-6'}>{children}</div>
      </Collapse>
    </div>
  )
}

export function renderAdvancedSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  const serverName = getSettingsHostServerName(model, t)
  const title = t('auto.components.settings.Settings.1c87f8d024', 'Advanced')
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="advanced"
      title={title}
      hideHeader={!model.settingsSearchQuery.trim()}
      searchEntries={navigation.getSectionSearchEntries('advanced')}
    >
      <AdvancedSettingsDisclosure
        title={title}
        searching={Boolean(model.settingsSearchQuery.trim())}
        description={
          serverName === null
            ? t(
                'auto.components.settings.Settings.499c1cd7f9',
                'Low-level compatibility settings for troubleshooting.'
              )
            : t(
                'components.settings.advanced.localOnlyNotice',
                'Compatibility settings apply to this computer only. {{host}} keeps its own settings.',
                { host: serverName }
              )
        }
      >
        {view.isSectionMounted('advanced') ? (
          <AdvancedPane settings={model.settings} updateSettings={model.updateSettings} />
        ) : null}
      </AdvancedSettingsDisclosure>
    </SettingsSection>
  ) : null
}

export function renderDevSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  return model.showDesktopOnlySettings && import.meta.env.DEV ? (
    <SettingsSection
      id="dev"
      title={t('auto.components.settings.Settings.3eac6fb97f', 'Dev tools')}
      description={t(
        'auto.components.settings.Settings.devDescription',
        'Dev-only tools for exercising UI states.'
      )}
      searchEntries={navigation.getSectionSearchEntries('dev')}
    >
      {DevToolsPane && view.isSectionMounted('dev') ? (
        <Suspense fallback={null}>
          <DevToolsPane />
        </Suspense>
      ) : null}
    </SettingsSection>
  ) : null
}

export function renderExperimentalSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="experimental"
      title={t('auto.components.settings.Settings.8b017f2506', 'Experimental')}
      description={t(
        'auto.components.settings.Settings.075341c763',
        'New features that are still taking shape. Give them a try.'
      )}
      searchEntries={navigation.getSectionSearchEntries('experimental')}
      // Option-click unlocks hidden staff controls for this session, matching Updates.
      onTitleClick={(event) => {
        if (event.altKey) {
          model.setHiddenExperimentalUnlocked((previous) => !previous)
        }
      }}
    >
      {view.isSectionMounted('experimental') ? (
        <ExperimentalPane
          settings={model.settings}
          updateSettings={model.updateSettings}
          hostScope={model.settingsHostScope}
          hiddenExperimentalUnlocked={model.hiddenExperimentalUnlocked}
          optInOnlyExperimentRows={model.optInOnlyExperimentRows}
        />
      ) : null}
    </SettingsSection>
  )
}

export function renderPluginsSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element | null {
  const { model, view } = context
  return model.showDesktopOnlySettings ? (
    <PluginsSettingsSection
      mounted={view.isSectionMounted('plugins')}
      settings={model.settings}
      updateSettings={model.updateSettingsOrThrow}
    />
  ) : null
}
