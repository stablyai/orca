import type { Translate } from '@/i18n/use-translate'
import { getAccountsCopilotSearchEntries } from '../accounts-copilot-search'
import {
  ACCOUNTS_SECTION_IDS,
  getAccountsCursorSearchEntries,
  getAccountsGrokSearchEntries
} from '../accounts-search'

export type RemoteCliUsageProvider = 'grok' | 'cursor' | 'copilot'

export const REMOTE_CLI_PROVIDER_META: Record<
  RemoteCliUsageProvider,
  {
    sectionId: string
    agent: 'grok' | 'cursor' | 'copilot'
    docsUrl: string
  }
> = {
  grok: {
    sectionId: ACCOUNTS_SECTION_IDS.grok,
    agent: 'grok',
    docsUrl: 'https://docs.x.ai/build/overview'
  },
  cursor: {
    sectionId: ACCOUNTS_SECTION_IDS.cursor,
    agent: 'cursor',
    docsUrl: 'https://cursor.com/dashboard/spending'
  },
  copilot: {
    sectionId: ACCOUNTS_SECTION_IDS.copilot,
    agent: 'copilot',
    docsUrl: 'https://github.com/settings/copilot'
  }
}

export function remoteCliSearchKeywords(provider: RemoteCliUsageProvider): string[] {
  const entries =
    provider === 'grok'
      ? getAccountsGrokSearchEntries()
      : provider === 'cursor'
        ? getAccountsCursorSearchEntries()
        : getAccountsCopilotSearchEntries()
  return entries.flatMap((entry) => entry.keywords ?? [])
}

export function remoteCliHeaderCopy(
  provider: RemoteCliUsageProvider,
  hostLabel: string,
  t: Translate
): { title: string; description: string; linkLabel: string } {
  if (provider === 'grok') {
    return {
      title: t('auto.components.settings.GrokAccountsSection.a1b2c3d4e5', 'Grok (xAI)'),
      description: t(
        'auto.components.settings.RemoteCliUsageAccountsSection.grokSubtitle',
        'Shows Grok CLI usage reported by {{server}}.',
        { server: hostLabel }
      ),
      linkLabel: t('auto.components.settings.GrokAccountsSection.0d8e77bc40', 'Grok CLI docs')
    }
  }
  if (provider === 'cursor') {
    return {
      title: t('auto.components.settings.CursorAccountsSection.title', 'Cursor'),
      description: t(
        'auto.components.settings.RemoteCliUsageAccountsSection.cursorSubtitle',
        'Shows Cursor plan usage reported by {{server}}.',
        { server: hostLabel }
      ),
      linkLabel: t(
        'auto.components.settings.CursorAccountsSection.dashboardLink',
        'Cursor dashboard'
      )
    }
  }
  return {
    title: t('auto.components.settings.CopilotAccountsSection.title', 'GitHub Copilot'),
    description: t(
      'auto.components.settings.RemoteCliUsageAccountsSection.copilotSubtitle',
      'Shows GitHub Copilot AI credit usage reported by {{server}}.',
      { server: hostLabel }
    ),
    linkLabel: t('auto.components.settings.CopilotAccountsSection.settingsLink', 'Copilot settings')
  }
}

export function remoteCliSignedOutCopy(
  provider: RemoteCliUsageProvider,
  hostLabel: string,
  t: Translate
): { title: string; detail: string } {
  if (provider === 'grok') {
    return {
      title: t(
        'auto.components.settings.RemoteCliUsageAccountsSection.grokSignedOut',
        'Not signed in to Grok CLI on {{server}}',
        { server: hostLabel }
      ),
      detail: t(
        'auto.components.settings.RemoteCliUsageAccountsSection.grokSignedOutHelp',
        'Run grok login on {{server}}, then click Refresh usage here.',
        { server: hostLabel }
      )
    }
  }
  if (provider === 'cursor') {
    return {
      title: t(
        'auto.components.settings.RemoteCliUsageAccountsSection.cursorSignedOut',
        'No Cursor sign-in found on {{server}}',
        { server: hostLabel }
      ),
      detail: t(
        'auto.components.settings.RemoteCliUsageAccountsSection.cursorSignedOutHelp',
        'Sign in with Cursor IDE or run cursor-agent login on {{server}}, then click Refresh usage here.',
        { server: hostLabel }
      )
    }
  }
  return {
    title: t(
      'auto.components.settings.RemoteCliUsageAccountsSection.copilotSignedOut',
      'No GitHub Copilot CLI sign-in found on {{server}}',
      { server: hostLabel }
    ),
    detail: t(
      'auto.components.settings.RemoteCliUsageAccountsSection.copilotSignedOutHelp',
      'Run copilot login on {{server}}, then click Refresh usage here.',
      { server: hostLabel }
    )
  }
}
