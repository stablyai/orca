import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

const getTerminalTypographySearchEntryCatalog = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.terminal.search.8afdce471f', 'Font size'),
    description: translate(
      'auto.components.settings.terminal.search.0fe0073f0c',
      'Default terminal font size for new panes and live updates.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.103cdb862f',
        'typography'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.33031c1465', 'text size')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.651c993c32', 'Font family'),
    description: translate(
      'auto.components.settings.terminal.search.0acdc17891',
      'Default terminal font family for new panes and live updates.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.103cdb862f',
        'typography'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.b0bb76ae6b', 'font')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.7fabc609fa', 'Font weight'),
    description: translate(
      'auto.components.settings.terminal.search.98c18f2c77',
      'Controls the terminal text font weight.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.103cdb862f',
        'typography'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.20ce287cc6', 'weight')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.c1794a43d7', 'Line height'),
    description: translate(
      'auto.components.settings.terminal.search.36a1b38bc8',
      'Controls the terminal line height multiplier.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.103cdb862f',
        'typography'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.7341e3d00e',
        'line height'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.b2f52cb96c', 'spacing')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.e3dae5017c', 'Font ligatures'),
    description: translate(
      'auto.components.settings.terminal.search.893aa92997',
      'Render programming ligatures (e.g. => → ≠ ≥) for fonts that ship them. "Auto" enables ligatures only for known ligature fonts (Fira Code, JetBrains Mono, Cascadia Code, Iosevka, etc.).'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.103cdb862f',
        'typography'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.afc8d5f790', 'ligatures'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.7ab424c4d3', 'ligature'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.7f7640c29e', 'fira code'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.35c2311a33',
        'jetbrains mono'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.e3aeea308e',
        'cascadia code'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.6ded6297fe', 'iosevka'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.a16224d16a', 'calt'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.d5e6c7fab1',
        'font features'
      )
    ]
  }
])

export const getTerminalTypographySearchEntries = createLocalizedCatalog(() => [
  ...getTerminalTypographySearchEntryCatalog()
])

export const getTerminalAdvancedTypographySearchEntries = createLocalizedCatalog(() =>
  getTerminalTypographySearchEntryCatalog().slice(2)
)

export const getTerminalRenderingSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.search.screenReader.title',
      'Screen Reader Support'
    ),
    description: translate(
      'auto.components.settings.terminal.search.screenReader.description',
      'Keep a text copy of the visible rows so screen readers can read terminal output. Panes are drawn to a canvas, which exposes no text on its own.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.screenReader.accessibility',
        'accessibility'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.screenReader.a11y',
        'a11y'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.screenReader.screenReader',
        'screen reader'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.screenReader.voiceover',
        'voiceover'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.screenReader.narrator',
        'narrator'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.screenReader.nvda',
        'nvda'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.screenReader.assistive',
        'assistive'
      )
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.b1061a2826', 'GPU acceleration'),
    description: translate(
      'auto.components.settings.terminal.search.8f9f953de7',
      'Controls whether the terminal uses xterm.js WebGL rendering. Auto tries WebGL when the renderer is supported, with conservative fallback for software or unknown GPU renderers.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.db82cb13b0', 'gpu'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.4b4e80d850',
        'acceleration'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.6cddc858ba', 'webgl'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.fffa9ab980', 'renderer'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.bc7ae1f7c0', 'rendering'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.7d924d870d', 'graphics'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.1abcf4d7de', 'linux')
    ]
  },
  {
    title: translate(
      'auto.components.settings.terminal.search.minimumContrast.26ffe2edb6',
      'Color contrast'
    ),
    description: translate(
      'auto.components.settings.terminal.search.minimumContrast.description',
      'Improve text readability or preserve the colors chosen by terminal programs.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.contrast',
        'contrast'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.minimum',
        'minimum'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.ratio',
        'ratio'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.readability',
        'readability'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.wcag',
        'wcag'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.powerline',
        'powerline'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.statusline',
        'statusline'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.dim',
        'dim'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.colors',
        'colors'
      )
    ]
  },
  ...getTerminalBoldBrightSearchEntry()
])

export const getTerminalBoldBrightSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'components.settings.TerminalRendering.boldBrightTitle',
      'Bold text in bright colors'
    ),
    description: translate(
      'components.settings.TerminalRendering.boldBrightDescription',
      'Draw bold text in the bright variant of the eight base ANSI colors. Turn off to keep them in their normal colors.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword('components.settings.terminal.search.bold', 'bold'),
      ...translateSearchKeyword('components.settings.terminal.search.bright', 'bright'),
      ...translateSearchKeyword('components.settings.terminal.search.ansi', 'ansi'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.minimumContrast.colors',
        'colors'
      )
    ]
  }
])

export const getTerminalCursorSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.terminal.search.990137dab4', 'Cursor shape'),
    description: translate(
      'auto.components.settings.terminal.search.275a9d6395',
      'Default cursor appearance for Orca terminal panes.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.6eaf7ee0e4', 'cursor'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.a6e9dcc829', 'bar'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.015c82349f', 'block'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.eefd1d8332', 'underline')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.b03d01fd49', 'Blinking Cursor'),
    description: translate(
      'auto.components.settings.terminal.search.a27f6edf52',
      'Uses the blinking variant of the selected cursor shape.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.6eaf7ee0e4', 'cursor'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.25f606d9e5', 'blink')
    ]
  },
  {
    title: translate('auto.components.settings.terminal.search.317af36f37', 'Cursor opacity'),
    description: translate(
      'auto.components.settings.terminal.search.d4f7d1ce5c',
      'Opacity of the terminal cursor.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.6eaf7ee0e4', 'cursor'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.46d99ef4bb', 'opacity'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.4f7f8f28ca',
        'transparency'
      )
    ]
  }
])
