import { useAppStore } from '@/store'
import { SharedLinksSettingsPane } from '../bots/SharedLinksSettingsPane'
import { SessionHistorySettingsPane } from '../session-history/SessionHistorySettingsPane'
import { ArtifactsSettingsPane } from '../artifacts/ArtifactsSettingsPane'
export { renderBrainSettingsSection } from '../brain/brain-settings-section'
export { renderCloudAccountsSettingsSection } from '../cloud-accounts/cloud-accounts-settings-section'
import { AutomationsSettingsPane } from '../automations/AutomationsSettingsPane'
import { getGeneralSubPageTitle } from '../general/general-sub-pages'
import { GeneralPane } from '../general/GeneralPane'
import { IntegrationsHostBadge, IntegrationsPane } from '../integrations/IntegrationsPane'
import { MobileSettingsPane } from '../mobile/MobileSettingsPane'
import { TopoAccountSettingsPane } from '../accounts/topo/TopoAccountSettingsPane'
import { ServerTopoAccountPane } from '../accounts/topo/ServerTopoAccountPane'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'
import { SettingsSetupGuidePane } from '../setup-guide/SettingsSetupGuidePane'
import { ShareSkillsSettingsPane } from '../skills/sharing/ShareSkillsSettingsPane'
import { SettingsSection } from '../section-layout/SettingsSection'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { WorkspaceCleanupSettingsPane } from '../workspace-cleanup/WorkspaceCleanupSettingsPane'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'

export function renderTopoAccountSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  const serverName = getSettingsHostServerName(model, t)
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="topo-account"
      title={t('auto.components.settings.topoAccount.title', 'Topo Account')}
      description={
        serverName === null
          ? t(
              'auto.components.settings.topoAccount.description',
              'Share work instantly and reach your desktop from Topo Mobile wherever you are.'
            )
          : t(
              'components.settings.topoAccount.server.sectionDescription',
              'The Topo account {{host}} runs as, for its bots’ Slack, GitHub, Linear and webhooks.',
              { host: serverName }
            )
      }
      searchEntries={navigation.getSectionSearchEntries('topo-account')}
    >
      {!view.isSectionMounted('topo-account') ? null : !model.settingsHostScope.available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : (
        <SettingsGroup bodyClassName="py-4">
          {model.settingsHostScope.target.kind === 'environment' ? (
            <ServerTopoAccountPane environmentId={model.settingsHostScope.target.environmentId} />
          ) : (
            <TopoAccountSettingsPane />
          )}
        </SettingsGroup>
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
        'Finish the core workflows that make Topo useful for parallel agent work.'
      )}
      searchEntries={navigation.getSectionSearchEntries('setup-guide')}
      bodyClassName="overflow-hidden"
    >
      {view.isSectionMounted('setup-guide') ? (
        <SettingsSetupGuidePane hostScope={model.settingsHostScope} />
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
          onSelectSubPage={(page, sectionId) => {
            if (sectionId) {
              useAppStore
                .getState()
                .openSettingsTarget({ pane: 'general', repoId: null, sectionId })
              return
            }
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
      badge="Beta"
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
      badge="Beta"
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
): React.JSX.Element {
  const { navigation, view } = context
  return (
    <SettingsSection
      id="share-skills"
      title={t('auto.components.settings.shareSkills.ca754fefa1', 'Share skills')}
      badge="Beta"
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
        'Search everything your agents have said and done, on this computer and on any paired Topo server.'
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
        "Remove workspaces you're done with. Before removing anything, Topo checks again for unsaved work."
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
