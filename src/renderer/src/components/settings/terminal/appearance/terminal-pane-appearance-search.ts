import { getTerminalClipboardSearchEntries } from '../terminal-clipboard-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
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
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.846a7a1204', 'pane'],
      ['auto.components.settings.terminal.search.46d99ef4bb', 'opacity'],
      ['auto.components.settings.terminal.search.6c4c85ba43', 'dimming']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.9ae234eae2', 'Divider thickness'),
    description: translate(
      'auto.components.settings.terminal.search.e58d4040d0',
      'Width of the line between panes.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.846a7a1204', 'pane'],
      ['auto.components.settings.terminal.search.781f49d942', 'divider'],
      ['auto.components.settings.terminal.search.f637a7dee9', 'thickness']
    ])
  }
])

export const getTerminalEqualizeSplitsEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.TerminalInteraction.equalizeSplits',
    'Equalize terminal splits'
  ),
  description: translate(
    'components.settings.TerminalInteraction.equalizeSplitsDescription',
    'Share space evenly in a row or column when you split or close a pane.'
  ),
  keywords: searchKeywords([
    [
      'components.settings.TerminalInteraction.balance',
      'balance',
      { aliases: ['rebalance', 'even', 'equalise'] }
    ],
    ['auto.components.settings.terminal.search.846a7a1204', 'pane']
  ])
}))

export const getTerminalAnimateSplitsEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.TerminalInteraction.animateSplits',
    'Animate terminal splits'
  ),
  description: translate(
    'components.settings.TerminalInteraction.animateSplitsDescription',
    'Smoothly resize panes when you split or close a terminal.'
  ),
  keywords: searchKeywords([
    [
      'auto.components.settings.terminal.search.846a7a1204',
      'pane',
      { aliases: ['animation', 'motion', 'transition'] }
    ]
  ])
}))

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
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal'],
      ['auto.components.settings.terminal.search.scroll', 'scroll'],
      ['components.settings.terminal.search.typing', 'typing'],
      ['components.settings.terminal.search.input', 'input'],
      ['auto.components.settings.terminal.clipboard.search.5fb3512e8c', 'paste'],
      ['components.settings.terminal.search.jump', 'jump'],
      ['components.settings.terminal.search.bottom', 'bottom'],
      ['components.settings.terminal.search.scrollback', 'scrollback'],
      ['components.settings.terminal.search.snap', 'snap'],
      ['components.settings.terminal.search.position', 'position']
    ])
  }
])

export const getTerminalAgentExitResumeSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'components.settings.TerminalInteraction.agentExitResumeTitle',
      'Offer to resume an agent that stopped'
    ),
    description: translate(
      'components.settings.TerminalInteraction.agentExitResumeDescription',
      'When an agent in a terminal crashes, is killed or loses its terminal, ask to resume its conversation. A normal exit only offers it in one line.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal'],
      ['auto.components.settings.terminal.search.agent', 'agent'],
      ['components.settings.terminal.search.resume', 'resume'],
      ['components.settings.terminal.search.crash', 'crash'],
      ['components.settings.terminal.search.exit', 'exit'],
      ['components.settings.terminal.search.session', 'session']
    ])
  }
])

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
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal'],
      ['auto.components.settings.terminal.search.scroll', 'scroll'],
      ['auto.components.settings.terminal.search.scrolling', 'scrolling'],
      ['auto.components.settings.terminal.search.speed', 'speed'],
      ['auto.components.settings.terminal.search.wheel', 'wheel'],
      ['auto.components.settings.terminal.search.ea364ce6e4', 'mouse'],
      ['auto.components.settings.terminal.search.trackpad', 'trackpad'],
      ['auto.components.settings.terminal.search.tui', 'tui']
    ])
  },
  getTerminalEqualizeSplitsEntry(),
  getTerminalAnimateSplitsEntry(),
  ...getTerminalScrollOnUserInputSearchEntry(),
  ...getTerminalAgentExitResumeSearchEntry(),
  {
    title: translate(
      'auto.components.settings.terminal.search.1b00063795',
      'Ask before closing running terminals'
    ),
    description: translate(
      'auto.components.settings.terminal.search.ask_before_closing_running_terminals_description',
      'Confirm before closing a terminal with an active command or agent.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.10f9fb6fea', 'settings'],
      ['auto.components.settings.terminal.search.a0c44061ee', 'confirm'],
      ['auto.components.settings.terminal.search.close_terminal', 'close'],
      ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal'],
      ['auto.components.settings.terminal.search.running', 'running'],
      ['auto.components.settings.terminal.search.command', 'command'],
      ['auto.components.settings.terminal.search.agent', 'agent'],
      ['auto.components.settings.terminal.search.process', 'process'],
      ['auto.components.settings.terminal.search.prompt', 'prompt'],
      ['auto.components.settings.terminal.search.stop', 'stop']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.64f6b4fdf6', 'Focus follows mouse'),
    description: translate(
      'auto.components.settings.terminal.search.17cc3ea102',
      'Hover over a terminal pane to focus it without clicking.'
    ),
    keywords: [
      ...searchKeywords([
        ['auto.components.settings.terminal.search.f5d1e3d472', 'focus'],
        ['auto.components.settings.terminal.search.b5116e7b12', 'follows'],
        ['auto.components.settings.terminal.search.ea364ce6e4', 'mouse'],
        ['auto.components.settings.terminal.search.d1fa00a9cb', 'hover'],
        ['auto.components.settings.terminal.search.846a7a1204', 'pane']
      ]),
      // Keep product names searchable without translation.
      'Ghostty',
      'ghostty',
      ...searchKeywords([['auto.components.settings.terminal.search.f036794286', 'active']])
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
    keywords: searchKeywords([
      ['components.settings.terminal.search.predictive', 'predictive'],
      ['components.settings.terminal.search.localEcho', 'local echo'],
      ['components.settings.terminal.search.echo', 'echo'],
      ['components.settings.terminal.search.remote', 'remote'],
      ['components.settings.terminal.search.ssh', 'ssh'],
      ['components.settings.terminal.search.latency', 'latency'],
      ['components.settings.terminal.search.lag', 'lag'],
      ['components.settings.terminal.search.typing', 'typing'],
      ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal']
    ])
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
    keywords: searchKeywords([
      ['components.settings.terminal.search.predictive', 'predictive'],
      ['components.settings.terminal.search.echo', 'echo'],
      ['components.settings.terminal.search.underline', 'underline'],
      ['components.settings.terminal.search.dim', 'dim'],
      ['components.settings.terminal.search.style', 'style'],
      ['components.settings.terminal.search.remote', 'remote'],
      ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal']
    ])
  },
  ...getTerminalClipboardSearchEntries()
])
