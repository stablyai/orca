import { getTerminalBoldFontWeightSearchEntry } from './terminal-bold-font-weight-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getTerminalImageSearchEntries } from './terminal-image-search'

const getTerminalTypographySearchEntryCatalog = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.terminal.search.8afdce471f', 'Font size'),
    description: translate(
      'auto.components.settings.terminal.search.0fe0073f0c',
      'Default terminal font size for new panes and live updates.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.103cdb862f', 'typography'],
      ['auto.components.settings.terminal.search.33031c1465', 'text size']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.651c993c32', 'Font family'),
    description: translate(
      'auto.components.settings.terminal.search.0acdc17891',
      'Default terminal font family for new panes and live updates.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.103cdb862f', 'typography'],
      ['auto.components.settings.terminal.search.b0bb76ae6b', 'font']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.7fabc609fa', 'Font weight'),
    description: translate(
      'auto.components.settings.terminal.search.98c18f2c77',
      'Controls the terminal text font weight.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.103cdb862f', 'typography'],
      ['auto.components.settings.terminal.search.20ce287cc6', 'weight']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.c1794a43d7', 'Line height'),
    description: translate(
      'auto.components.settings.terminal.search.36a1b38bc8',
      'Controls the terminal line height multiplier.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.103cdb862f', 'typography'],
      ['auto.components.settings.terminal.search.7341e3d00e', 'line height'],
      ['auto.components.settings.terminal.search.b2f52cb96c', 'spacing']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.e3dae5017c', 'Font ligatures'),
    description: translate(
      'auto.components.settings.terminal.search.893aa92997',
      'Combine characters into symbols when supported. Auto recognizes fonts such as Fira Code and JetBrains Mono.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.103cdb862f', 'typography'],
      ['auto.components.settings.terminal.search.afc8d5f790', 'ligatures'],
      ['auto.components.settings.terminal.search.7ab424c4d3', 'ligature'],
      ['auto.components.settings.terminal.search.7f7640c29e', 'fira code'],
      ['auto.components.settings.terminal.search.35c2311a33', 'jetbrains mono'],
      ['auto.components.settings.terminal.search.e3aeea308e', 'cascadia code'],
      ['auto.components.settings.terminal.search.6ded6297fe', 'iosevka'],
      ['auto.components.settings.terminal.search.a16224d16a', 'calt'],
      ['auto.components.settings.terminal.search.d5e6c7fab1', 'font features']
    ])
  },
  ...getTerminalBoldFontWeightSearchEntry()
])

export const getTerminalTypographySearchEntries = createLocalizedCatalog(() => [
  ...getTerminalTypographySearchEntryCatalog()
])

export const getTerminalAdvancedTypographySearchEntries = createLocalizedCatalog(() =>
  getTerminalTypographySearchEntryCatalog().slice(2)
)

export const getTerminalRenderingSearchEntries = createLocalizedCatalog(() => [
  ...getTerminalScreenReaderSearchEntry(),
  {
    title: translate('auto.components.settings.terminal.search.b1061a2826', 'GPU acceleration'),
    description: translate(
      'auto.components.settings.terminal.search.8f9f953de7',
      'Auto tries WebGL and falls back to the DOM for software or unknown GPUs.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.db82cb13b0', 'gpu'],
      ['auto.components.settings.terminal.search.4b4e80d850', 'acceleration'],
      ['auto.components.settings.terminal.search.6cddc858ba', 'webgl'],
      ['auto.components.settings.terminal.search.fffa9ab980', 'renderer'],
      ['auto.components.settings.terminal.search.bc7ae1f7c0', 'rendering'],
      ['auto.components.settings.terminal.search.7d924d870d', 'graphics'],
      ['auto.components.settings.terminal.search.1abcf4d7de', 'linux']
    ])
  },
  {
    title: translate(
      'auto.components.settings.terminal.search.minimumContrast.26ffe2edb6',
      'Color contrast'
    ),
    description: translate(
      'auto.components.settings.terminal.search.minimumContrast.description',
      'Improve readability or keep the app’s original colors.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.minimumContrast.contrast', 'contrast'],
      ['auto.components.settings.terminal.search.minimumContrast.minimum', 'minimum'],
      ['auto.components.settings.terminal.search.minimumContrast.ratio', 'ratio'],
      ['auto.components.settings.terminal.search.minimumContrast.readability', 'readability'],
      ['auto.components.settings.terminal.search.minimumContrast.wcag', 'wcag'],
      ['auto.components.settings.terminal.search.minimumContrast.powerline', 'powerline'],
      ['auto.components.settings.terminal.search.minimumContrast.statusline', 'statusline'],
      ['auto.components.settings.terminal.search.minimumContrast.dim', 'dim'],
      ['auto.components.settings.terminal.search.minimumContrast.colors', 'colors']
    ])
  },
  ...getTerminalBoldBrightSearchEntry(),
  ...getTerminalImageSearchEntries()
])

export const getTerminalScreenReaderSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.terminal.search.screenReader.title',
      'Screen reader support'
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
  }
])

export const getTerminalBoldBrightSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'components.settings.TerminalRendering.boldBrightTitle',
      'Bold text in bright colors'
    ),
    description: translate(
      'components.settings.TerminalRendering.boldBrightDescription',
      'Use brighter versions of the eight base ANSI colors for bold text.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['components.settings.terminal.search.bold', 'bold'],
      ['components.settings.terminal.search.bright', 'bright'],
      ['components.settings.terminal.search.ansi', 'ansi'],
      ['auto.components.settings.terminal.search.minimumContrast.colors', 'colors']
    ])
  }
])

export const getTerminalCursorSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.terminal.search.990137dab4', 'Cursor shape'),
    description: translate(
      'auto.components.settings.terminal.search.275a9d6395',
      'Default cursor appearance for Orca terminal panes.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.6eaf7ee0e4', 'cursor'],
      ['auto.components.settings.terminal.search.a6e9dcc829', 'bar'],
      ['auto.components.settings.terminal.search.015c82349f', 'block'],
      ['auto.components.settings.terminal.search.eefd1d8332', 'underline']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.b03d01fd49', 'Blinking cursor'),
    description: translate(
      'auto.components.settings.terminal.search.a27f6edf52',
      'Make the selected cursor shape blink.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.6eaf7ee0e4', 'cursor'],
      ['auto.components.settings.terminal.search.25f606d9e5', 'blink']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.317af36f37', 'Cursor opacity'),
    description: translate(
      'auto.components.settings.terminal.search.d4f7d1ce5c',
      'Opacity of the terminal cursor.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.6eaf7ee0e4', 'cursor'],
      ['auto.components.settings.terminal.search.46d99ef4bb', 'opacity'],
      ['auto.components.settings.terminal.search.4f7f8f28ca', 'transparency']
    ])
  }
])
