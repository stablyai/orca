import { GENERAL_SETTING_ANCHORS, generalSetting } from './general-setting-anchors'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getGeneralWorkspaceSearchDescriptors = createLocalizedCatalog(() => [
  generalSetting(GENERAL_SETTING_ANCHORS.folder, {
    title: translate('auto.components.settings.general.search.0e030ce4e3', 'Workspace directory'),
    description: translate(
      'auto.components.settings.general.search.d0bc793689',
      'Root directory where workspace folders are created.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.general.search.7baf524b04', 'workspace'),
      ...translateSearchKeyword('auto.components.settings.general.search.7887a2c262', 'folder'),
      ...translateSearchKeyword('auto.components.settings.general.search.fb4f338a3d', 'path'),
      ...translateSearchKeyword('auto.components.settings.general.search.df10666259', 'worktree'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.fe192b060e', 'host'),
      ...translateSearchKeyword('auto.components.settings.agents.search.be59907510', 'override')
    ]
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.worktrees, {
    title: translate(
      'auto.components.settings.general.search.externalWorktrees',
      'External worktrees'
    ),
    description: translate(
      'auto.components.settings.general.search.externalWorktreesDescription',
      'Choose whether worktrees created outside Orca appear by default.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.search.keywords.source', 'source'),
      ...translateSearchKeyword('settings.general.search.keywords.root', 'root'),
      ...translateSearchKeyword('settings.general.search.keywords.custom', 'custom'),
      ...translateSearchKeyword('settings.general.search.keywords.location', 'location'),
      ...translateSearchKeyword('settings.general.search.keywords.claude', 'Claude'),
      ...translateSearchKeyword('settings.general.search.keywords.gsd', 'GSD'),
      ...translateSearchKeyword(
        'auto.components.settings.general.search.externalKeyword',
        'external'
      ),
      ...translateSearchKeyword('settings.general.search.keywords.nonOrca', 'non-Orca'),
      ...translateSearchKeyword('auto.components.settings.general.search.visibility', 'visibility'),
      ...translateSearchKeyword('auto.components.settings.general.search.sidebar', 'sidebar'),
      ...translateSearchKeyword('auto.components.settings.agents.search.87fffe6c20', 'show'),
      ...translateSearchKeyword('auto.components.settings.agents.search.2e188c771c', 'hide'),
      ...translateSearchKeyword('auto.components.settings.general.search.df10666259', 'worktree')
    ]
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.nesting, {
    title: translate('settings.general.folder.perProject', 'Folder per project'),
    description: translate(
      'auto.components.settings.general.search.b9cffd374d',
      'Create workspaces inside a repo-named subfolder.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.general.search.11003cbcbd',
        'Nest workspaces'
      ),
      ...translateSearchKeyword('settings.general.search.keywords.nest', 'nest'),
      ...translateSearchKeyword('auto.components.settings.general.search.ec5049e510', 'nested'),
      ...translateSearchKeyword('auto.components.settings.general.search.9bde064915', 'subfolder'),
      ...translateSearchKeyword('auto.components.settings.general.search.93f6ec5e70', 'directory')
    ]
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.autoCloseSetupTerminal, {
    title: translate('settings.general.autoCloseSetupTerminal.title', 'Close Setup tab on success'),
    description: translate(
      'settings.general.autoCloseSetupTerminal.description',
      'Automatically close the Setup terminal tab after a setup script succeeds. Failed or interacted-with tabs stay open.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.autoCloseSetupTerminal.keywordSetup', 'setup'),
      ...translateSearchKeyword('settings.general.autoCloseSetupTerminal.keywordClose', 'close'),
      ...translateSearchKeyword('settings.general.autoCloseSetupTerminal.keywordTab', 'tab'),
      ...translateSearchKeyword('settings.general.autoCloseSetupTerminal.keywordScript', 'script')
    ]
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.openIn, {
    title: translate('auto.components.settings.general.search.da5c42780e', 'Open in apps'),
    description: translate(
      'auto.components.settings.general.search.a916662068',
      "Choose apps available from a workspace's Open in menu."
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.general.search.b8093e9a93', 'open in'),
      ...translateSearchKeyword('auto.components.settings.general.search.5a9df5566f', 'open menu'),
      ...translateSearchKeyword('auto.components.settings.general.search.e1ee631696', 'editor'),
      ...translateSearchKeyword('auto.components.settings.general.search.8fb00fcd05', 'launcher'),
      ...translateSearchKeyword('auto.components.settings.general.search.0cb3d94f00', 'cursor'),
      ...translateSearchKeyword('auto.components.settings.general.search.ebf8f056b5', 'zed'),
      ...translateSearchKeyword('settings.general.openInMenu.keyword.windsurf', 'windsurf'),
      ...translateSearchKeyword('settings.general.openInMenu.keyword.devin', 'devin'),
      ...translateSearchKeyword(
        'settings.general.openInMenu.keyword.devinDesktop',
        'devin desktop'
      ),
      ...translateSearchKeyword('settings.general.openInMenu.keyword.antigravity', 'antigravity'),
      ...translateSearchKeyword('auto.components.settings.general.search.dbeb1f348e', 'command'),
      ...translateSearchKeyword('auto.components.settings.general.search.68d03d9980', 'vscode'),
      ...translateSearchKeyword('auto.components.settings.general.search.c9d9636f24', 'finder'),
      ...translateSearchKeyword(
        'auto.components.settings.general.search.6c2ce8457c',
        'file explorer'
      )
    ]
  })
])
