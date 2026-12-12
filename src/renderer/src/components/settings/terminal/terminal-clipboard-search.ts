import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getTerminalClipboardEntriesByKey = createLocalizedCatalog(() => ({
  copyOnSelect: {
    title: translate(
      'auto.components.settings.terminal.clipboard.search.5639f17c59',
      'Copy on select'
    ),
    description: translate(
      'components.settings.terminal.clipboard.search.copyOnSelectDescription',
      'Automatically copy text you select in a terminal or chat to the clipboard as soon as the selection is made.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.10d73e22d3',
        'clipboard'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.a38508c419',
        'copy'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.797fdfe4ca',
        'select'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.c38c18be15',
        'selection'
      ),
      ...translateSearchKeyword(
        'components.settings.terminal.clipboard.search.highlight',
        'highlight'
      ),
      ...translateSearchKeyword('components.settings.terminal.clipboard.search.chat', 'chat'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.664789b73a',
        'auto'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.e87c6d776d',
        'automatic'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.737cef6de1',
        'x11'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.cf83ac3dbd',
        'linux'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.4043e294d2',
        'gnome'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.5fb3512e8c',
        'paste'
      )
    ]
  },
  osc52ClipboardWrites: {
    title: translate(
      'auto.components.settings.terminal.clipboard.search.eacb392fe3',
      'Allow TUI clipboard writes (OSC 52)'
    ),
    description: translate(
      'auto.components.settings.terminal.clipboard.search.459fea094a',
      'Let programs in the terminal copy to the system clipboard through OSC 52, including over SSH.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.62d1208b90',
        'osc 52'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.9dfc125cd3',
        'osc52'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.10d73e22d3',
        'clipboard'
      ),
      // Keep the product name searchable without translation.
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.zellij',
        'zellij',
        { englishOnly: true }
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.clipboard.search.grok', 'grok', {
        englishOnly: true
      }),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.5ffcd13c90',
        'tmux'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.2061d8db1a',
        'neovim'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.64533e30cc',
        'nvim'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.9fda309db9',
        'fzf'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.043b32faa1',
        'ssh'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.d106f44fb4',
        'remote'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.a38508c419',
        'copy'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.5fb3512e8c',
        'paste'
      )
    ]
  },
  trimGutterOnCopy: {
    title: translate('components.settings.TerminalInteraction.4ed43d5060', 'Trim gutter on copy'),
    description: translate(
      'components.settings.TerminalInteraction.copyTrimsGutterDescription',
      'Drop the left gutter agent output is painted behind, so copied text is not indented. Only the indent every selected line shares is removed.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.10d73e22d3',
        'clipboard'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.a38508c419',
        'copy'
      ),
      ...translateSearchKeyword('components.settings.terminal.clipboard.search.gutter', 'gutter'),
      ...translateSearchKeyword('components.settings.terminal.clipboard.search.indent', 'indent'),
      ...translateSearchKeyword('components.settings.terminal.clipboard.search.margin', 'margin'),
      ...translateSearchKeyword('components.settings.terminal.clipboard.search.leading', 'leading'),
      ...translateSearchKeyword(
        'components.settings.terminal.clipboard.search.whitespace',
        'whitespace'
      ),
      ...translateSearchKeyword('components.settings.terminal.clipboard.search.spaces', 'spaces'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.c38c18be15',
        'selection'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.5fb3512e8c',
        'paste'
      )
    ]
  }
}))

export const getTerminalClipboardSearchEntries = createLocalizedCatalog(() =>
  Object.values(getTerminalClipboardEntriesByKey())
)
