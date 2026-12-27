import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import type { Translate } from '@/i18n/use-translate'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { NATIVE_CHAT_RESUME_SETTING_SECTION_ID } from './native-chat-resume-setting-target'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_SETTING_SECTION_ID } from './native-chat-usage-limit-continue-setting-target'
import { getNativeChatSendShortcutLabel } from '@/lib/keyboard/native-chat-send-shortcut-label'
import { getChatBehaviorCompactionEntries } from './chat-behavior-compaction-search'

export const getChatBehaviorTitle = (t: Translate = translate): string =>
  t('components.settings.nativeChat.behaviorTitle', 'Behavior')

export const getChatBehaviorEntriesByKey = createLocalizedCatalog(() => ({
  resumeOnRestart: {
    targetSectionId: NATIVE_CHAT_RESUME_SETTING_SECTION_ID,
    title: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeTitle',
      'Resume running agents on restart'
    ),
    description: translate(
      'auto.components.settings.ExperimentalPane.nativeChat.resumeCopy',
      'Continue interrupted chats when Orca restarts. After this computer reboots, also reopen supported terminal agents and ask those that were working to continue.'
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.resumeSearchUpdate', 'update'],
      ['components.settings.nativeChat.resumeSearchRelaunch', 'relaunch']
    ])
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
    keywords: searchKeywords([
      ['components.settings.nativeChat.usageLimitContinueSearchLimit', 'usage limit'],
      ['components.settings.nativeChat.usageLimitContinueSearchReset', 'reset']
    ])
  },
  idleStop: {
    targetSectionId: 'chat-idle-stop',
    title: translate('components.settings.nativeChat.idleStopTitle', 'Stop idle agents after'),
    description: translate(
      'components.settings.nativeChat.idleStopCopy',
      'Free memory until your next message restarts the agent. Choose Never for agents that work between turns.'
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.idleStopSearchIdle', 'idle'],
      ['components.settings.nativeChat.idleStopSearchTimeout', 'timeout'],
      ['components.settings.nativeChat.idleStopSearchKeepAlive', 'keep alive']
    ])
  },
  ...getChatBehaviorCompactionEntries(),
  claudeArtifactTool: {
    targetSectionId: 'chat-claude-artifact-tool',
    title: translate('components.settings.nativeChat.claudeArtifactToolTitle', 'Claude Artifacts'),
    description: translate(
      'components.settings.nativeChat.claudeArtifactToolCopy',
      'Let Claude publish to claude.ai. Adds context and usage to every request starting with the next agent launch.'
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.claudeArtifactToolSearchArtifacts', 'artifacts'],
      ['components.settings.nativeChat.claudeArtifactToolSearchPublish', 'publish'],
      ['components.settings.nativeChat.claudeArtifactToolSearchTokens', 'tokens']
    ])
  },
  sendShortcut: {
    targetSectionId: 'chat-send-shortcut',
    title: translate('components.settings.nativeChat.sendShortcutTitle', 'Send messages with'),
    description: translate(
      'components.settings.nativeChat.sendShortcutCopy',
      'Choose {{shortcut}} or {{shiftShortcut}} to add new lines with Enter.',
      {
        shortcut: getNativeChatSendShortcutLabel('mod-enter'),
        shiftShortcut: getNativeChatSendShortcutLabel('shift-enter')
      }
    ),
    keywords: searchKeywords([
      [
        'components.settings.nativeChat.sendShortcutSearchNewLine',
        'new line',
        { aliases: ['newline', 'enter', 'return', 'cmd+enter', 'ctrl+enter', 'shift+enter'] }
      ],
      ['components.settings.nativeChat.sendShortcutSearchShortcut', 'keyboard shortcut']
    ])
  },
  autoCompactThresholds: {
    targetSectionId: 'chat-auto-compact-thresholds',
    title: translate(
      'components.settings.nativeChat.autoCompactTitle',
      'Auto-compact by context size'
    ),
    description: translate(
      'components.settings.nativeChat.autoCompactCopy',
      'Automatically runs /compact after a turn finishes once a chat reaches the configured token threshold, keeping the prompt cache warm and avoiding higher context pricing tiers.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.autoCompactSearchAutoCompact',
        'auto compact'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.autoCompactSearchThreshold',
        'threshold'
      ),
      ...translateSearchKeyword('components.settings.nativeChat.autoCompactSearchTokens', 'tokens'),
      ...translateSearchKeyword(
        'components.settings.nativeChat.autoCompactSearchContext',
        'context'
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
    keywords: searchKeywords([
      ['components.settings.nativeChat.queueSearchQueue', 'queue'],
      ['components.settings.nativeChat.queueSearchSteer', 'steer']
    ])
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
    keywords: searchKeywords([
      ['components.settings.nativeChat.scrollToLatestOnSendSearchPosition', 'position']
    ])
  },
  markNewMessages: {
    targetSectionId: 'chat-mark-new-messages',
    title: translate('components.settings.nativeChat.markNewMessagesTitle', 'Mark new messages'),
    description: translate(
      'components.settings.nativeChat.markNewMessagesCopy',
      'Mark where new messages start when you return. If you were at the latest message, scroll to the marker.'
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.markNewMessagesSearchUnread', 'unread']
    ])
  },
  linkPreviews: {
    targetSectionId: 'chat-link-previews',
    title: translate('components.settings.nativeChat.linkPreviewsTitle', 'Link previews'),
    description: translate(
      'components.settings.nativeChat.linkPreviewsCopy',
      'Hover over web links in chat or the terminal to preview them. The site can see Orca’s request.'
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.linkPreviewsSearchUnfurl', 'unfurl'],
      ['components.settings.nativeChat.linkPreviewsSearchHover', 'hover card']
    ])
  },
  bareGitHubReferences: {
    targetSectionId: 'chat-bare-github-references',
    title: translate(
      'components.settings.nativeChat.bareGitHubReferencesTitle',
      'Link #123 to GitHub in chat'
    ),
    description: translate(
      'components.settings.nativeChat.bareGitHubReferencesCopy',
      "Open the project's issues and pull requests. owner/repo#123 and full URLs always stay linked."
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.bareGitHubReferencesSearchNumber', 'issue number'],
      ['components.settings.nativeChat.bareGitHubReferencesSearchAutolink', 'autolink'],
      ['components.settings.nativeChat.bareGitHubReferencesSearchPreview', 'preview']
    ])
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
    keywords: searchKeywords([
      ['components.settings.nativeChat.composerSpellcheckSearchSpelling', 'spellcheck'],
      ['components.settings.nativeChat.composerSpellcheckSearchAutocorrect', 'autocorrect']
    ])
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
    keywords: searchKeywords([
      ['components.settings.nativeChat.composerMarkdownSearchMarkdown', 'markdown'],
      ['components.settings.nativeChat.composerMarkdownSearchRichText', 'rich text']
    ])
  },
  composerDetails: {
    targetSectionId: 'chat-composer-details',
    title: translate(
      'components.settings.nativeChat.displayFolderAndBranchDetailsTitle',
      'Show folder and branch'
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.composerDetailsSearchComposer', 'composer'],
      ['components.settings.nativeChat.composerDetailsSearchRow', 'bottom row'],
      ['components.settings.nativeChat.composerDetailsSearchBranch', 'branch'],
      ['components.settings.nativeChat.composerDetailsSearchFolder', 'folder']
    ])
  },
  continueInTerminalButton: {
    targetSectionId: 'chat-continue-in-terminal-button',
    title: translate(
      'components.settings.nativeChat.continueInTerminalButtonTitle',
      'Show "Open a copy in terminal" button'
    ),
    keywords: searchKeywords([
      ['components.settings.nativeChat.continueInTerminalButtonSearchCli', 'CLI']
    ])
  },
  promptSuggestions: {
    targetSectionId: 'chat-prompt-suggestions',
    title: translate('components.settings.nativeChat.promptSuggestionsTitle', 'Suggested prompts'),
    description: translate(
      'components.settings.nativeChat.promptSuggestionsCopy',
      'Press Tab to accept. Each suggestion counts as an extra Claude or Codex request.'
    ),
    keywords: [
      ...searchKeywords([
        ['components.settings.nativeChat.promptSuggestionsSearchNext', 'next prompt'],
        ['components.settings.nativeChat.promptSuggestionsSearchGhost', 'ghost text'],
        [
          'components.settings.nativeChat.promptSuggestionsSearchAgents',
          'ACP Antigravity OpenCode Grok'
        ]
      ]),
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
    keywords: searchKeywords([
      ['components.settings.nativeChat.shellEnvSearchVariables', 'environment variables'],
      ['components.settings.nativeChat.shellEnvSearchPath', 'PATH'],
      ['components.settings.nativeChat.shellEnvSearchProxy', 'proxy']
    ])
  }
}))

export function getChatBehaviorSearchEntries(t?: Translate): SettingsSearchEntry[] {
  return [{ title: getChatBehaviorTitle(t) }, ...Object.values(getChatBehaviorEntriesByKey())]
}
