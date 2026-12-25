import { expect, it } from 'vitest'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../../../../shared/connectors/local-connector-host-contract'
import { buildBotSettingsSections } from '../../settings/navigation/settings-navigation-bots-sections'
import { DIRECT_APPS } from '../apps/bot-app-catalog'
import { localConnectorStartupError } from '../connectors/bot-connector-status'
import {
  botsLinkSummary,
  localConnectorAvailable,
  settingsAccountConnectors
} from '../connectors/bot-connectors'

it('hides DingTalk from global settings without host support, but keeps recovery discoverable', () => {
  const visible = (view: { status: string; error?: string }) =>
    settingsAccountConnectors(
      (item) => item.id !== 'dingtalk' || localConnectorAvailable(view)
    ).some((item) => item.id === 'dingtalk')
  expect(visible({ status: 'off' })).toBe(false)
  expect(visible({ status: 'loading' })).toBe(false)
  expect(visible({ status: 'failed', error: 'unknown_method' })).toBe(false)
  expect(visible({ status: 'ready' })).toBe(true)
  const unreadable = { status: 'failed', error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE }
  expect(visible(unreadable)).toBe(true)
  expect(localConnectorStartupError(unreadable)).toBe(LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE)
  expect(DIRECT_APPS).toContainEqual({
    route: 'connector',
    connector: 'dingtalk',
    category: 'chat'
  })
})

it('keeps gated connectors out of static bot search even with a saved link', () => {
  const [section] = buildBotSettingsSections({
    isMac: true,
    isWindows: false,
    isLocalWindowsHost: false,
    isWebClient: false,
    botsEnabled: true,
    hostQueuesMessages: false,
    managedBrowserCreationEnabled: false,
    mobileEmulatorCreationEnabled: false,
    showWorkspaceCardLayout: false,
    sidebarAppearanceInSettings: false,
    worktreeCardStyleInSettings: false,
    floatingWorkspaceInSettings: false,
    floatingWorkspaceShortcutsActive: false,
    isDev: false,
    optInOnlyExperiments: { agentDashboard: false },
    isLinearConnected: false,
    repos: [],
    bots: [makeTestBot({ dingtalkApp: { clientId: 'fixture' } })]
  })
  const keywords = section.searchEntries?.[0].keywords
  expect(keywords).toContain('Slack')
  expect(keywords).not.toContain('DingTalk')
  expect(keywords).not.toContain('Telegram')
  expect(keywords).not.toContain('Feishu / Lark')
})

it('summarizes only DingTalk links regardless of the Slack connection', () => {
  const slack = makeTestBot({ slack: { teamId: 'team', appId: 'app' } })
  const linked = makeTestBot({ dingtalkApp: { clientId: 'fixture' } })
  expect(botsLinkSummary([slack], 'dingtalk')).toBe('No bots on DingTalk yet')
  expect(botsLinkSummary([linked], 'dingtalk')).toBe('Connected')
})
