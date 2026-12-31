import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getTerminalClipboardSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.clipboard.search.5639f17c59',
      'Copy on select'
    ),
    description: translate(
      'components.settings.terminal.clipboard.search.copyOnSelectDescription',
      'Automatically copy text selected in a terminal or chat.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.clipboard.search.10d73e22d3', 'clipboard'],
      ['auto.components.settings.terminal.clipboard.search.a38508c419', 'copy'],
      ['auto.components.settings.terminal.clipboard.search.797fdfe4ca', 'select'],
      ['auto.components.settings.terminal.clipboard.search.c38c18be15', 'selection'],
      ['components.settings.terminal.clipboard.search.highlight', 'highlight'],
      ['components.settings.terminal.clipboard.search.chat', 'chat'],
      ['auto.components.settings.terminal.clipboard.search.664789b73a', 'auto'],
      ['auto.components.settings.terminal.clipboard.search.e87c6d776d', 'automatic'],
      ['auto.components.settings.terminal.clipboard.search.737cef6de1', 'x11'],
      ['auto.components.settings.terminal.clipboard.search.cf83ac3dbd', 'linux'],
      ['auto.components.settings.terminal.clipboard.search.4043e294d2', 'gnome'],
      ['auto.components.settings.terminal.clipboard.search.5fb3512e8c', 'paste']
    ])
  },
  {
    title: translate(
      'auto.components.settings.terminal.clipboard.search.eacb392fe3',
      'Allow clipboard writes (OSC 52)'
    ),
    description: translate(
      'auto.components.settings.terminal.clipboard.search.459fea094a',
      'Let terminal apps copy via OSC 52, including over SSH.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.clipboard.search.62d1208b90', 'osc 52'],
      ['auto.components.settings.terminal.clipboard.search.9dfc125cd3', 'osc52'],
      ['auto.components.settings.terminal.clipboard.search.10d73e22d3', 'clipboard'],
      // Keep the product name searchable without translation.
      [
        'auto.components.settings.terminal.clipboard.search.zellij',
        'zellij',
        { englishOnly: true }
      ],
      ['auto.components.settings.terminal.clipboard.search.grok', 'grok', { englishOnly: true }],
      ['auto.components.settings.terminal.clipboard.search.5ffcd13c90', 'tmux'],
      ['auto.components.settings.terminal.clipboard.search.2061d8db1a', 'neovim'],
      ['auto.components.settings.terminal.clipboard.search.64533e30cc', 'nvim'],
      ['auto.components.settings.terminal.clipboard.search.9fda309db9', 'fzf'],
      ['auto.components.settings.terminal.clipboard.search.043b32faa1', 'ssh'],
      ['auto.components.settings.terminal.clipboard.search.d106f44fb4', 'remote'],
      ['auto.components.settings.terminal.clipboard.search.a38508c419', 'copy'],
      ['auto.components.settings.terminal.clipboard.search.5fb3512e8c', 'paste']
    ])
  },
  {
    title: translate(
      'components.settings.TerminalInteraction.4ed43d5060',
      'Trim indentation on copy'
    ),
    description: translate(
      'components.settings.TerminalInteraction.copyTrimsGutterDescription',
      'Remove only the leading spaces shared by all selected lines.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.clipboard.search.10d73e22d3', 'clipboard'],
      ['auto.components.settings.terminal.clipboard.search.a38508c419', 'copy'],
      ['components.settings.terminal.clipboard.search.gutter', 'gutter'],
      ['components.settings.terminal.clipboard.search.indent', 'indent'],
      ['components.settings.terminal.clipboard.search.margin', 'margin'],
      ['components.settings.terminal.clipboard.search.leading', 'leading'],
      ['components.settings.terminal.clipboard.search.whitespace', 'whitespace'],
      ['components.settings.terminal.clipboard.search.spaces', 'spaces'],
      ['auto.components.settings.terminal.clipboard.search.c38c18be15', 'selection'],
      ['auto.components.settings.terminal.clipboard.search.5fb3512e8c', 'paste']
    ])
  }
])

export const getTerminalSelectionCommentsSearchEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.TerminalInteraction.selectionCommentsTitle',
    'Comment on selected text in agent terminals'
  ),
  description: translate(
    'components.settings.TerminalInteraction.selectionCommentsDescription',
    'Select text in an agent terminal to type or dictate a comment and send pending comments together on Enter.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal'],
    ['auto.components.settings.terminal.clipboard.search.797fdfe4ca', 'select'],
    ['auto.components.settings.terminal.clipboard.search.c38c18be15', 'selection'],
    ['components.settings.terminal.selectionComments.search.comment', 'comment'],
    ['components.settings.terminal.selectionComments.search.comments', 'comments'],
    ['components.settings.terminal.selectionComments.search.quote', 'quote'],
    ['components.settings.terminal.selectionComments.search.agent', 'agent'],
    ['components.settings.terminal.selectionComments.search.dictate', 'dictate'],
    ['components.settings.terminal.selectionComments.search.review', 'review'],
    [
      'components.settings.terminal.selectionComments.search.claude',
      'claude',
      { englishOnly: true }
    ],
    ['components.settings.terminal.selectionComments.search.codex', 'codex', { englishOnly: true }]
  ])
}))
