import { useAppStore } from '@/store'
import { SharedLinksSettingsPane } from '../bots/SharedLinksSettingsPane'
import { SessionHistorySettingsPane } from '../session-history/SessionHistorySettingsPane'
import { ArtifactsSettingsPane } from '../artifacts/ArtifactsSettingsPane'
import { AutomationsSettingsPane } from '../automations/AutomationsSettingsPane'
import { getGeneralSubPageTitle } from '../general/general-sub-pages'
import { GeneralPane } from '../general/GeneralPane'
import { IntegrationsHostBadge, IntegrationsPane } from '../integrations/IntegrationsPane'
import { MobileSettingsPane } from '../mobile/MobileSettingsPane'
import { OrcaAccountSettingsPane } from '../accounts/orca/OrcaAccountSettingsPane'
import { OrcaAccountOptionalBadge } from '../accounts/orca/OrcaAccountOptionalBadge'
import { ServerOrcaAccountPane } from '../accounts/orca/ServerOrcaAccountPane'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'
import { SettingsSetupGuidePane } from '../setup-guide/SettingsSetupGuidePane'
import { ShareSkillsSettingsPane } from '../skills/sharing/ShareSkillsSettingsPane'
import { SettingsSection } from '../section-layout/SettingsSection'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  getAdvancedSettingsDescription,
  getSettingsHostServerName,
  type SettingsRenderContext
} from './settings-render-context'
import { isNestedSettingsSection } from '../navigation/settings-pages'
import { WorkspaceCleanupSettingsPane } from '../workspace-cleanup/WorkspaceCleanupSettingsPane'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'

export function renderOrcaAccountSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  const serverName = getSettingsHostServerName(model, t)
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="orca-account"
      title={t('auto.components.settings.orcaAccount.title', 'Orca Account')}
      badgeAccessory={serverName === null ? <OrcaAccountOptionalBadge /> : null}
      description={
        serverName === null
          ? t(
              'auto.components.settings.orcaAccount.description',
              'Share work instantly and reach your desktop from Orca Mobile wherever you are.'
            )
          : t(
              'components.settings.orcaAccount.server.sectionDescription',
              'The Orca account {{host}} runs as, for its bots’ Slack, GitHub, Linear and webhooks.',
              { host: serverName }
            )
      }
      searchEntries={navigation.getSectionSearchEntries('orca-account')}
    >
      {!view.isSectionMounted('orca-account') ? null : !model.settingsHostScope.available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : model.settingsHostScope.target.kind === 'environment' ? (
        <ServerOrcaAccountPane environmentId={model.settingsHostScope.target.environmentId} />
      ) : (
        <OrcaAccountSettingsPane />
      )}
    </SettingsSection>
  ) : null
}

export function renderSetupGuideSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="setup-guide"
      title={t('auto.components.settings.Settings.6d119427ef', 'Onboarding checklist')}
      description={t(
        'auto.components.settings.Settings.6855b0f77d',
        'Finish the core workflows that make Orca useful for parallel agent work.'
      )}
      searchEntries={navigation.getSectionSearchEntries('setup-guide')}
      bodyClassName="overflow-hidden"
    >
      {view.isSectionMounted('setup-guide') ? (
        // The page has no Host menu, so a server picked elsewhere must not be changed here.
        <SettingsSetupGuidePane
          hostScope={model.isWebClient ? model.settingsHostScope : LOCAL_SETTINGS_HOST_SCOPE}
        />
      ) : null}
    </SettingsSection>
  )
}

export function renderGeneralSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, interactions, navigation, terminal, view, actions } = context
  const subPage = model.settingsSearchQuery.trim() ? null : model.generalSubPage
  const general = t('auto.components.settings.Settings.7807c11c4d', 'General')
  return (
    <SettingsSection
      id="general"
      back={
        subPage
          ? {
              label: t('settings.breadcrumb.back', 'Back to {{label}}', { label: general }),
              onBack: () => void actions.scrollToSection('general')
            }
          : undefined
      }
      title={subPage ? getGeneralSubPageTitle(subPage, t) : general}
      searchEntries={navigation.getSectionSearchEntries('general')}
    >
      {view.isSectionMounted('general') ? (
        <GeneralPane
          subPage={model.generalSubPage}
          nestedSections={navigation.navSections
            .filter((section) => isNestedSettingsSection(section.id))
            .map(({ id, title, description }) => ({
              id,
              title,
              description:
                id === 'advanced' ? getAdvancedSettingsDescription(model, t) : description
            }))}
          onOpenSection={(id) => void actions.scrollToSection(id)}
          onSelectSubPage={(page, sectionId) => {
            if (sectionId) {
              useAppStore
                .getState()
                .openSettingsTarget({ pane: 'general', repoId: null, sectionId })
              return
            }
            model.setActiveSectionId('general')
            model.setGeneralSubPage(page)
            model.setHighlightedSettingsTarget(null)
            model.setSettingsSearchQuery('')
            interactions.contentScrollRef.current?.scrollTo({ top: 0 })
          }}
          settings={model.settings}
          updateSettings={model.updateSettings}
          hostScope={model.settingsHostScope}
          fontSuggestions={model.terminalFontSuggestions}
          onRequestFontSuggestions={interactions.requestFontSuggestions}
          wslSupportedPlatform={terminal.localWslSupportedPlatform}
          wslAvailable={terminal.localWindowsRuntimeCapabilities.wslAvailable}
          wslDistros={terminal.localWindowsRuntimeCapabilities.wslDistros}
          wslCapabilitiesLoading={terminal.localWindowsRuntimeCapabilities.isLoading}
        />
      ) : null}
    </SettingsSection>
  )
}

export function renderIntegrationsSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="integrations"
      title={t('auto.components.settings.Settings.c9ca101a3b', 'Integrations')}
      badgeAccessory={<IntegrationsHostBadge hostScope={model.settingsHostScope} />}
      description={t(
        'auto.components.settings.Settings.b07041697f',
        'Connect GitHub, GitLab, Linear, and source-hosting services.'
      )}
      searchEntries={navigation.getSectionSearchEntries('integrations')}
    >
      {view.isSectionMounted('integrations') ? (
        <IntegrationsPane hostScope={model.settingsHostScope} />
      ) : null}
    </SettingsSection>
  )
}

export function renderMobileSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  const serverName = getSettingsHostServerName(model, t)
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="mobile"
      title={t('auto.components.settings.Settings.c40dadaac8', 'Mobile')}
      badge={t('auto.hooks.useSettingsNavigationMetadata.40d80bad8a', 'Beta')}
      description={
        serverName === null
          ? t(
              'auto.components.settings.Settings.c6c01ac209',
              'Control terminals and agents from your phone.'
            )
          : t(
              'components.settings.mobile.remoteHostDescription',
              'Control terminals and agents on {{host}} from your phone.',
              { host: serverName }
            )
      }
      searchEntries={navigation.getSectionSearchEntries('mobile')}
    >
      {view.isSectionMounted('mobile') ? (
        <MobileSettingsPane hostScope={model.settingsHostScope} />
      ) : null}
    </SettingsSection>
  ) : null
}

export function renderAutomationsSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="automations"
      title={t('auto.components.settings.automations.title', 'Automations')}
      description={t(
        'auto.components.settings.automations.description',
        'Schedule agent work and choose whether Automations appears in the sidebar.'
      )}
      searchEntries={navigation.getSectionSearchEntries('automations')}
    >
      {view.isSectionMounted('automations') ? (
        <AutomationsSettingsPane settings={model.settings} updateSettings={model.updateSettings} />
      ) : null}
    </SettingsSection>
  )
}

export function renderArtifactsSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="artifacts"
      title={t('auto.components.settings.artifacts.title', 'Artifacts')}
      badge={t('auto.hooks.useSettingsNavigationMetadata.40d80bad8a', 'Beta')}
      description={t(
        'auto.components.settings.artifacts.description',
        'Share HTML and Markdown files with your team and manage their public links.'
      )}
      searchEntries={navigation.getSectionSearchEntries('artifacts')}
    >
      {view.isSectionMounted('artifacts') ? (
        <ArtifactsSettingsPane
          hostScope={model.settingsHostScope}
          settings={model.settings}
          updateSettings={model.updateSettings}
        />
      ) : null}
    </SettingsSection>
  )
}

export function renderShareSkillsSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { navigation, view } = context
  if (!navigation.navSections.some((section) => section.id === 'share-skills')) {
    return null
  }
  return (
    <SettingsSection
      id="share-skills"
      title={t('auto.components.settings.shareSkills.ca754fefa1', 'Share skills')}
      badge={t('auto.hooks.useSettingsNavigationMetadata.40d80bad8a', 'Beta')}
      description={t(
        'auto.components.settings.shareSkills.description',
        'Share your skills with an unlisted link. Anyone who has it can install them.'
      )}
      searchEntries={navigation.getSectionSearchEntries('share-skills')}
    >
      {view.isSectionMounted('share-skills') ? (
        <ShareSkillsSettingsPane hostScope={context.model.settingsHostScope} />
      ) : null}
    </SettingsSection>
  )
}

export function renderSharedLinksSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { navigation, view } = context
  if (!navigation.navSections.some((section) => section.id === 'shared-links')) {
    return null
  }
  return (
    <SettingsSection
      id="shared-links"
      title={t('settings.sharedLinks.title', 'Shared links')}
      description={t('settings.sharedLinks.description', "Links you've published.")}
      searchEntries={navigation.getSectionSearchEntries('shared-links')}
    >
      {view.isSectionMounted('shared-links') ? <SharedLinksSettingsPane /> : null}
    </SettingsSection>
  )
}

export function renderSessionHistorySettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="session-history"
      title={t('sessionHistory.settings.title', 'Agent Session Search')}
      description={t(
        'sessionHistory.settings.description',
        'Search agent conversations and actions here and on paired servers.'
      )}
      searchEntries={navigation.getSectionSearchEntries('session-history')}
    >
      {view.isSectionMounted('session-history') ? (
        <SessionHistorySettingsPane
          settings={model.settings}
          updateSettings={model.updateSettingsOrThrow}
        />
      ) : null}
    </SettingsSection>
  )
}

export function renderWorkspaceCleanupSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  // A paired browser's settings are its own; the cleanup rules live on the host it pairs with.
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="workspace-cleanup"
      title={t('components.settings.workspaceCleanup.title', 'Workspace Cleanup')}
      description={t(
        'components.settings.workspaceCleanup.description',
        'Orca rechecks for unsaved work before removing workspaces.'
      )}
      searchEntries={navigation.getSectionSearchEntries('workspace-cleanup')}
    >
      {view.isSectionMounted('workspace-cleanup') ? (
        <WorkspaceCleanupSettingsPane
          // A change waiting on its preview belongs to the host it was made for.
          key={runtimeTargetEnvironmentId(model.settingsHostScope.target) ?? 'local'}
          hostScope={model.settingsHostScope}
          settings={model.settings}
          updateSettings={model.updateSettingsOrThrow}
        />
      ) : null}
    </SettingsSection>
  ) : null
}
