import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import type { Translate } from '@/i18n/use-translate'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { NATIVE_CHAT_RESUME_SETTING_SECTION_ID } from './native-chat-resume-setting-target'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID } from './native-chat-usage-limit-continue-setting-target'

export const NATIVE_CHAT_AGENT_AUTO_RESTART_SETTING_SECTION_ID = 'native-chat-agent-auto-restart'

export const getChatBehaviorTitle = (t: Translate = translate): string =>
  t('components.settings.nativeChat.behaviorTitle', 'Behavior')

export const getChatBehaviorEntriesByKey = createLocalizedCatalog(() => ({
  resumeOnRestart: {
    targetSectionId: NATIVE_CHAT_RESUME_SETTING_SECTION_ID,
    title: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeTitle',
      'Resume working chats automatically after a restart'
    ),
    description: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeCopy',
      'When Orca quits or installs an update, chats that were working are automatically resumed when Orca is reopened.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.nativeChat.resumeSearchUpdate', 'update'),
      ...translateSearchKeyword('components.settings.nativeChat.resumeSearchRelaunch', 'relaunch')
    ]
  },
  agentAutoRestart: {
    targetSectionId: NATIVE_CHAT_AGENT_AUTO_RESTART_SETTING_SECTION_ID,
    title: translate(
      'components.settings.nativeChat.agentAutoRestartTitle',
      'Restart stopped chat agents'
    ),
    description: translate(
      'components.settings.nativeChat.agentAutoRestartCopy',
      "When a chat's agent is killed or crashes, Orca resumes it in the same session with the same settings, up to 3 times in 10 minutes. Never after /exit or Ctrl+C."
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.agentAutoRestartSearchCrash',
        'crash'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.agentAutoRestartSearchMemory',
        'out of memory'
      )
    ]
  },
  autoContinueAfterUsageLimit: {
    targetSectionId: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID,
    title: translate(
      'components.settings.nativeChat.usageLimitContinueTitle',
      'Continue chats automatically when a usage limit resets'
    ),
    description: translate(
      'components.settings.nativeChat.usageLimitContinueCopy',
      'Orca sends "Continue where you left off. Retry with the same models you were using, including for subagents." when the limit resets. Applies to all chats with a known reset time.'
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
      "Ends a chat's agent once the chat has been idle this long, to free memory. The chat stays, and your next message starts the agent again. Choose Never for agents that keep working in the background between turns."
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
  claudeArtifactTool: {
    targetSectionId: 'chat-claude-artifact-tool',
    title: translate(
      'components.settings.nativeChat.claudeArtifactToolTitle',
      "Claude's Artifact tool"
    ),
    description: translate(
      'components.settings.nativeChat.claudeArtifactToolCopy',
      "Lets Claude publish pages to claude.ai from a chat. The tool adds context to every request, which counts toward your Claude usage. Applies the next time a chat's agent starts."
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
      'Messages sent while the agent works wait as cards until the turn ends, instead of going into the running turn. Cmd/Ctrl+Enter does the opposite for one message, and with nothing typed steers the first waiting card into the running turn. Messages with images wait as cards too.'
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
      'Sending while scrolled up jumps to the latest message and follows the reply. Turn off to keep your place.'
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
    title: translate(
      'components.settings.nativeChat.markNewMessagesTitle',
      'Mark new messages when returning to a chat'
    ),
    description: translate(
      'components.settings.nativeChat.markNewMessagesCopy',
      'Coming back to a chat draws a New line above what arrived while you were away, and scrolls to it if you were reading the latest.'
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
      'Hovering a web link shows a preview card. Orca fetches the page to build it, so the site can see the request.'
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
      'Underlines misspelled words and applies system text replacements in the message box. Turn off to stop both here without changing them system-wide.'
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
      'Shows bold, lists, headings and code blocks styled in the message box. The agent still gets exactly the Markdown you typed.'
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
      'Display folder and branch details'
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
  promptSuggestions: {
    targetSectionId: 'chat-prompt-suggestions',
    title: translate('components.settings.nativeChat.promptSuggestionsTitle', 'Suggested prompts'),
    description: translate(
      'components.settings.nativeChat.promptSuggestionsCopy',
      "After Claude or Codex replies, its guess at your next message shows in the empty message box. Press Tab to use it. Each guess is an extra request that counts toward that agent's usage."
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
      'Use your shell environment'
    ),
    description: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.shellEnvCopy',
      'Codex and Claude chats start with every variable your login shell exports, the same as a terminal. Turn off to choose which ones they get.'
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
