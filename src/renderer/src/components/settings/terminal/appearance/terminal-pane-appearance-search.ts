import { getTerminalClipboardSearchEntries } from '../terminal-clipboard-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getTerminalPaneAppearanceSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.search.6e795fc619',
      'Inactive pane opacity'
    ),
    description: translate(
      'auto.components.settings.terminal.search.18dd5026c6',
      'Dim panes that don’t have focus.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.846a7a1204', 'pane'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.46d99ef4bb', 'opacity'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.6c4c85ba43', 'dimming')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.9ae234eae2', 'Divider thickness'),
    description: translate(
      'auto.components.settings.terminal.search.e58d4040d0',
      'Width of the line between panes.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.846a7a1204', 'pane'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.781f49d942', 'divider'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.f637a7dee9', 'thickness')
    ]
  }
])

export const getTerminalScrollOnUserInputSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'components.settings.TerminalInteraction.4c690cdfc3',
      'Scroll to bottom on input'
    ),
    description: translate(
      'components.settings.TerminalInteraction.scrollOnUserInputDescription',
      'Jump to the latest output when you type or paste.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.39ea7c0d28', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.scroll', 'scroll'),
      ...translateSearchKeyword('components.settings.terminal.search.typing', 'typing'),
      ...translateSearchKeyword('components.settings.terminal.search.input', 'input'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.5fb3512e8c',
        'paste'
      ),
      ...translateSearchKeyword('components.settings.terminal.search.jump', 'jump'),
      ...translateSearchKeyword('components.settings.terminal.search.bottom', 'bottom'),
      ...translateSearchKeyword('components.settings.terminal.search.scrollback', 'scrollback'),
      ...translateSearchKeyword('components.settings.terminal.search.snap', 'snap'),
      ...translateSearchKeyword('components.settings.terminal.search.position', 'position')
    ]
  }
])

export const getTerminalScrollbarSearchEntries = createLocalizedCatalog(() => {
  const keywords = [
    ...translateSearchKeyword('auto.components.settings.terminal.search.39ea7c0d28', 'terminal'),
    ...translateSearchKeyword('auto.components.settings.terminal.search.scroll', 'scroll'),
    ...translateSearchKeyword('components.settings.terminal.search.scrollbar', 'scrollbar'),
    ...translateSearchKeyword('components.settings.terminal.search.accessibility', 'accessibility')
  ]
  return {
    alwaysVisible: {
      title: translate(
        'components.settings.TerminalInteraction.scrollbarAlwaysVisible',
        'Always show scrollbar'
      ),
      description: translate(
        'components.settings.TerminalInteraction.scrollbarAlwaysVisibleDescription',
        'Keep the terminal scrollbar visible instead of only while hovering or scrolling.'
      ),
      keywords
    },
    width: {
      title: translate('components.settings.TerminalInteraction.scrollbarWidth', 'Scrollbar width'),
      description: translate(
        'components.settings.TerminalInteraction.scrollbarWidthDescription',
        'Width of the terminal scrollbar in pixels. A wider bar is easier to see and drag.'
      ),
      keywords
    }
  }
})

export const getTerminalPaneInteractionSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.search.scrollSpeed.dd481aaad2',
      'Scroll speed'
    ),
    description: translate(
      'auto.components.settings.terminal.search.scrollSpeed.description',
      'Adjust normal, fast and full-screen terminal scrolling.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.39ea7c0d28', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.scroll', 'scroll'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.scrolling', 'scrolling'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.speed', 'speed'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.wheel', 'wheel'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.ea364ce6e4', 'mouse'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.trackpad', 'trackpad'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.tui', 'tui')
    ]
  },
  ...getTerminalScrollOnUserInputSearchEntry(),
  ...Object.values(getTerminalScrollbarSearchEntries()),
  {
    title: translate(
      'auto.components.settings.terminal.search.1b00063795',
      'Ask before closing running terminals'
    ),
    description: translate(
      'auto.components.settings.terminal.search.ask_before_closing_running_terminals_description',
      'Confirm before closing a terminal with an active command or agent.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.10f9fb6fea', 'settings'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.a0c44061ee', 'confirm'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.close_terminal', 'close'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.39ea7c0d28', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.running', 'running'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.command', 'command'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.agent', 'agent'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.process', 'process'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.prompt', 'prompt'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.stop', 'stop')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.64f6b4fdf6', 'Focus follows mouse'),
    description: translate(
      'auto.components.settings.terminal.search.17cc3ea102',
      'Hover over a terminal pane to focus it without clicking.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f5d1e3d472', 'focus'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.b5116e7b12', 'follows'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.ea364ce6e4', 'mouse'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.d1fa00a9cb', 'hover'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.846a7a1204', 'pane'),
      // Keep product names searchable without translation.
      'Ghostty',
      'ghostty',
      ...translateSearchKeyword('auto.components.settings.terminal.search.f036794286', 'active')
    ]
  },
  {
    title: translate(
      'components.settings.TerminalPredictiveEcho.title',
      'Predict typing in remote terminals'
    ),
    description: translate(
      'components.settings.TerminalPredictiveEcho.searchDescription',
      'Display text before the remote host confirms each keystroke to reduce typing lag.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.terminal.search.predictive', 'predictive'),
      ...translateSearchKeyword('components.settings.terminal.search.localEcho', 'local echo'),
      ...translateSearchKeyword('components.settings.terminal.search.echo', 'echo'),
      ...translateSearchKeyword('components.settings.terminal.search.remote', 'remote'),
      ...translateSearchKeyword('components.settings.terminal.search.ssh', 'ssh'),
      ...translateSearchKeyword('components.settings.terminal.search.latency', 'latency'),
      ...translateSearchKeyword('components.settings.terminal.search.lag', 'lag'),
      ...translateSearchKeyword('components.settings.terminal.search.typing', 'typing'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.39ea7c0d28', 'terminal')
    ]
  },
  {
    title: translate(
      'components.settings.TerminalPredictiveEcho.styleTitle',
      'Predicted text style'
    ),
    description: translate(
      'components.settings.TerminalPredictiveEcho.styleDescription',
      'Style typed text until the remote host confirms it.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.terminal.search.predictive', 'predictive'),
      ...translateSearchKeyword('components.settings.terminal.search.echo', 'echo'),
      ...translateSearchKeyword('components.settings.terminal.search.underline', 'underline'),
      ...translateSearchKeyword('components.settings.terminal.search.dim', 'dim'),
      ...translateSearchKeyword('components.settings.terminal.search.style', 'style'),
      ...translateSearchKeyword('components.settings.terminal.search.remote', 'remote'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.39ea7c0d28', 'terminal')
    ]
  },
  ...getTerminalClipboardSearchEntries()
])
