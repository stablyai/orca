import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import type { Translate } from '@/i18n/use-translate'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { NATIVE_CHAT_RESUME_SETTING_SECTION_ID } from './native-chat-resume-setting-target'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID } from './native-chat-usage-limit-continue-setting-target'

export const getChatBehaviorTitle = (t: Translate = translate): string =>
  t('components.settings.nativeChat.behaviorTitle', 'Behavior')

export const getChatBehaviorEntriesByKey = createLocalizedCatalog(() => ({
  resumeOnRestart: {
    targetSectionId: NATIVE_CHAT_RESUME_SETTING_SECTION_ID,
    title: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeTitle',
      'Resume running chats on restart'
    ),
    description: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeCopy',
      'Resume chats that were working when Orca quit or updated.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.nativeChat.resumeSearchUpdate', 'update'),
      ...translateSearchKeyword('components.settings.nativeChat.resumeSearchRelaunch', 'relaunch')
    ]
  },
  autoContinueAfterUsageLimit: {
    targetSectionId: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID,
    title: translate(
      'components.settings.nativeChat.usageLimitContinueTitle',
      'Resume chats when usage limits reset'
    ),
    description: translate(
      'components.settings.nativeChat.usageLimitContinueCopy',
      'When the limit resets at a known time, Orca asks the agent to resume with the same models, including for subagents.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.usageLimitContinueSearchLimit',
        'usage limit'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.usageLimitContinueSearchReset',
        'reset'
      )
    ]
  },
  idleStop: {
    targetSectionId: 'chat-idle-stop',
    title: translate('components.settings.nativeChat.idleStopTitle', 'Stop idle agents after'),
    description: translate(
      'components.settings.nativeChat.idleStopCopy',
      'Free memory until your next message restarts the agent. Choose Never for agents that work between turns.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.nativeChat.idleStopSearchIdle', 'idle'),
      ...translateSearchKeyword('components.settings.nativeChat.idleStopSearchTimeout', 'timeout'),
      ...translateSearchKeyword(
        'components.settings.nativeChat.idleStopSearchKeepAlive',
        'keep alive'
      )
    ]
  },
  idleCompaction: {
    targetSectionId: 'chat-idle-compaction',
    title: translate(
      'components.settings.nativeChat.idleCompactionTitle',
      'Compact idle Claude chats'
    ),
    description: translate(
      'components.settings.nativeChat.idleCompactionCopy',
      "When a Claude chat over 200k tokens sits idle for most of an hour, compacts it before Claude's prompt cache expires, so your next message costs far less of your usage. Claude Code does the same in a terminal."
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.idleCompactionSearchCompact',
        'compact'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.idleCompactionSearchCache',
        'cache'
      ),
      ...translateSearchKeyword('components.settings.nativeChat.idleCompactionSearchUsage', 'usage')
    ]
  },
  openCodeCompaction: {
    targetSectionId: 'setting-chat-opencode-compaction',
    title: translate(
      'components.settings.nativeChat.openCodeCompactionTitle',
      'Auto-compact OpenCode chats'
    ),
    description: translate(
      'components.settings.nativeChat.openCodeCompactionCopy',
      'When an OpenCode chat grows large, OpenCode may compact the conversation and post a summary. Turn this off to disable automatic compaction for OpenCode chats launched by Orca.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.openCodeCompactionSearchCompact',
        'compact'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.openCodeCompactionSearchSummary',
        'summary'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.openCodeCompactionSearchOpenCode',
        'opencode'
      )
    ]
  },
  claudeArtifactTool: {
    targetSectionId: 'chat-claude-artifact-tool',
    title: translate('components.settings.nativeChat.claudeArtifactToolTitle', 'Claude Artifacts'),
    description: translate(
      'components.settings.nativeChat.claudeArtifactToolCopy',
      'Let Claude publish to claude.ai. Adds context and usage to every request starting with the next agent launch.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.claudeArtifactToolSearchArtifacts',
        'artifacts'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.claudeArtifactToolSearchPublish',
        'publish'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.claudeArtifactToolSearchTokens',
        'tokens'
      )
    ]
  },
  queueFollowUps: {
    targetSectionId: 'chat-queue-follow-ups',
    title: translate('components.settings.nativeChat.followUpBehaviorTitle', 'Queue follow-ups'),
    description: translate(
      'components.settings.nativeChat.followUpBehaviorCopy',
      'Hold messages and images until the turn ends. Cmd/Ctrl+Enter reverses this for one message. With an empty box, it sends the first queued message now.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.nativeChat.queueSearchQueue', 'queue'),
      ...translateSearchKeyword('components.settings.nativeChat.queueSearchSteer', 'steer')
    ]
  },
  scrollToLatestOnSend: {
    targetSectionId: 'chat-scroll-to-latest-on-send',
    title: translate(
      'components.settings.nativeChat.scrollToLatestOnSendTitle',
      'Scroll to latest when sending'
    ),
    description: translate(
      'components.settings.nativeChat.scrollToLatestOnSendCopy',
      'Follow the reply when you send a message, even if you’ve scrolled up.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.scrollToLatestOnSendSearchPosition',
        'position'
      )
    ]
  },
  markNewMessages: {
    targetSectionId: 'chat-mark-new-messages',
    title: translate('components.settings.nativeChat.markNewMessagesTitle', 'Mark new messages'),
    description: translate(
      'components.settings.nativeChat.markNewMessagesCopy',
      'Mark where new messages start when you return. If you were at the latest message, scroll to the marker.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.markNewMessagesSearchUnread',
        'unread'
      )
    ]
  },
  linkPreviews: {
    targetSectionId: 'chat-link-previews',
    title: translate('components.settings.nativeChat.linkPreviewsTitle', 'Link previews'),
    description: translate(
      'components.settings.nativeChat.linkPreviewsCopy',
      'Hover to preview a link. The site can see Orca’s request.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.linkPreviewsSearchUnfurl',
        'unfurl'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.linkPreviewsSearchHover',
        'hover card'
      )
    ]
  },
  composerSpellcheck: {
    targetSectionId: 'chat-composer-spellcheck',
    title: translate(
      'components.settings.nativeChat.composerSpellcheckTitle',
      'Spellcheck and autocorrect'
    ),
    description: translate(
      'components.settings.nativeChat.composerSpellcheckCopy',
      'Underline misspellings and apply system text replacements in the chat box.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerSpellcheckSearchSpelling',
        'spellcheck'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerSpellcheckSearchAutocorrect',
        'autocorrect'
      )
    ]
  },
  composerMarkdown: {
    targetSectionId: 'chat-composer-markdown',
    title: translate(
      'components.settings.nativeChat.composerMarkdownTitle',
      'Format Markdown as you type'
    ),
    description: translate(
      'components.settings.nativeChat.composerMarkdownCopy',
      'Preview formatting in the message box. The agent receives your original Markdown.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerMarkdownSearchMarkdown',
        'markdown'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerMarkdownSearchRichText',
        'rich text'
      )
    ]
  },
  composerDetails: {
    targetSectionId: 'chat-composer-details',
    title: translate(
      'components.settings.nativeChat.displayFolderAndBranchDetailsTitle',
      'Show folder and branch'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerDetailsSearchComposer',
        'composer'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerDetailsSearchRow',
        'bottom row'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerDetailsSearchBranch',
        'branch'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.composerDetailsSearchFolder',
        'folder'
      )
    ]
  },
  continueInTerminalButton: {
    targetSectionId: 'chat-continue-in-terminal-button',
    title: translate(
      'components.settings.nativeChat.continueInTerminalButtonTitle',
      'Show Continue in terminal button'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.continueInTerminalButtonSearchCli',
        'CLI'
      )
    ]
  },
  promptSuggestions: {
    targetSectionId: 'chat-prompt-suggestions',
    title: translate('components.settings.nativeChat.promptSuggestionsTitle', 'Suggested prompts'),
    description: translate(
      'components.settings.nativeChat.promptSuggestionsCopy',
      'Press Tab to accept. Each suggestion counts as an extra Claude or Codex request.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.promptSuggestionsSearchNext',
        'next prompt'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.promptSuggestionsSearchGhost',
        'ghost text'
      ),
      // Russian wording for both the old «промпт» and the glossary «запрос» spellings; users search either.
      'Предлагаемые промпты',
      'следующий промпт',
      'следующий запрос'
    ]
  },
  shellEnvironment: {
    targetSectionId: 'chat-shell-environment',
    title: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.shellEnvTitle',
      'Share shell variables with chats'
    ),
    description: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.shellEnvCopy',
      'Claude and Codex inherit all exported login shell variables. Turn off to choose which to share.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.shellEnvSearchVariables',
        'environment variables'
      ),
      ...translateSearchKeyword('components.settings.nativeChat.shellEnvSearchPath', 'PATH'),
      ...translateSearchKeyword('components.settings.nativeChat.shellEnvSearchProxy', 'proxy')
    ]
  }
}))

export function getChatBehaviorSearchEntries(t?: Translate): SettingsSearchEntry[] {
  return [{ title: getChatBehaviorTitle(t) }, ...Object.values(getChatBehaviorEntriesByKey())]
}
