import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { SOURCE_CONTROL_ACTION_IDS } from '#shared/source-control/ai/recipes/source-control-ai-actions'
import { getSourceControlActionLabel } from './source-control-action-recipe-options'

export const PR_CREATION_DEFAULTS_SETTING_ID = 'source-control-pr-creation-defaults'

export const getShowSourceControlAiActionsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.commit.message.ai.search.24dbdfca78',
      'Show Source Control AI actions'
    ),
    description: translate(
      'auto.components.settings.commit.message.ai.search.0b946b2abe',
      'Adds action recipes for Source Control commit, pull request, branch-name, and fix actions.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.commit.message.ai.search.c33cb1b982', 'ai'],
      ['auto.components.settings.commit.message.ai.search.127d512e75', 'commit'],
      ['auto.components.settings.commit.message.ai.search.93e5210da8', 'message'],
      ['auto.components.settings.commit.message.ai.search.8e9cc598d7', 'generate'],
      ['auto.components.settings.commit.message.ai.search.3766941527', 'agent'],
      ['auto.components.settings.commit.message.ai.search.f121bec167', 'claude'],
      ['auto.components.settings.commit.message.ai.search.542e1a00a7', 'codex'],
      ['auto.components.settings.commit.message.ai.search.82109d627d', 'source control'],
      ['auto.components.settings.commit.message.ai.search.ee14a9e9f7', 'enabled']
    ])
  })
)

export const getActionRecipesSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.commit.message.ai.search.3c4e5e5938',
    'Action recipes'
  ),
  description: translate(
    'auto.components.settings.commit.message.ai.search.18b6d38835',
    'Agent, CLI arguments, and command template used by each Source Control AI button.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.commit.message.ai.search.3766941527', 'agent'],
    ['auto.components.settings.commit.message.ai.search.0f29331fed', 'arguments'],
    ['auto.components.settings.commit.message.ai.search.61117e57f3', 'args'],
    ['auto.components.settings.commit.message.ai.search.57c851a68c', 'cli'],
    ['auto.components.settings.commit.message.ai.search.f4731b22bf', 'command'],
    ['auto.components.settings.commit.message.ai.search.8e0bcc5d99', 'model'],
    ['auto.components.settings.commit.message.ai.search.b7d50da4d8', 'template'],
    ['auto.components.settings.commit.message.ai.search.402f101af8', 'prompt'],
    ['auto.components.settings.commit.message.ai.search.37c65bbb44', 'fix'],
    ['auto.components.settings.commit.message.ai.search.c46e665f7e', 'checks'],
    ['auto.components.settings.commit.message.ai.search.53e8504fb2', 'ci'],
    ['auto.components.settings.commit.message.ai.search.d22a6459e4', 'conflicts'],
    ['auto.components.settings.commit.message.ai.search.127d512e75', 'commit'],
    ['auto.components.settings.commit.message.ai.search.110be48b81', 'pull request'],
    ['auto.components.settings.commit.message.ai.search.d32936bb2a', 'branch'],
    ...SOURCE_CONTROL_ACTION_IDS.map((actionId) => getSourceControlActionLabel(actionId))
  ])
}))

export const getHostedReviewCreationDefaultsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    targetSectionId: PR_CREATION_DEFAULTS_SETTING_ID,
    title: translate(
      'auto.components.settings.commit.message.ai.search.eefd33788c',
      'PR creation defaults'
    ),
    description: translate(
      'auto.components.settings.commit.message.ai.search.001ca3f2af',
      'Defaults used when the Create PR composer opens.'
    ),
    keywords: searchKeywords([
      [
        'auto.components.settings.CommitMessageAiPane.2dafc7646e',
        'Hosted-review creation defaults'
      ],
      ['auto.components.settings.CommitMessageAiPane.19e10a12bb', 'hosted review'],
      ['auto.components.settings.commit.message.ai.search.110be48b81', 'pull request'],
      ['auto.components.settings.CommitMessageAiPane.fdee745b87', 'merge request'],
      ['auto.components.settings.commit.message.ai.search.b261c88609', 'pr'],
      ['auto.components.settings.commit.message.ai.search.7e264b926b', 'draft'],
      ['auto.components.settings.commit.message.ai.search.b7d50da4d8', 'template'],
      ['auto.components.settings.commit.message.ai.search.8e9cc598d7', 'generate'],
      ['auto.components.settings.commit.message.ai.search.181cdb0637', 'open'],
      ['auto.components.settings.CommitMessageAiPane.6ba48f07a4', 'Draft by default'],
      [
        'auto.components.settings.CommitMessageAiPane.d8b6764d79',
        'Use review template when available'
      ],
      [
        'auto.components.settings.CommitMessageAiPane.d5f0de6309',
        'Generate details when opening Create PR'
      ],
      [
        'auto.components.settings.CommitMessageAiPane.7662715213',
        'Open hosted review after creation'
      ]
    ])
  })
)

export const getAiReviewSettingsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('aiReview.settings.title', 'Review with AI'),
  description: translate(
    'aiReview.settings.description',
    'Prompt and custom command reviewers for AI review passes on a workspace’s changes.'
  ),
  keywords: searchKeywords([
    ['aiReview.settings.keywordReview', 'review'],
    ['aiReview.settings.keywordReviewer', 'reviewer'],
    ['aiReview.settings.keywordPrompt', 'prompt'],
    ['aiReview.settings.keywordFindings', 'findings']
  ])
}))

export const getCommitMessageAiPaneSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    getShowSourceControlAiActionsSearchEntry(),
    getActionRecipesSearchEntry(),
    getHostedReviewCreationDefaultsSearchEntry(),
    getAiReviewSettingsSearchEntry()
  ]
)
