import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { i18n } from '@/i18n/i18n'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { ShortcutRowsList } from './ShortcutRowsList'
import type { ShortcutRowsByGroup } from './ShortcutFilterRail'
import { localizeKeybindingDefinition } from './keybinding-title-copy'

// Settings chrome on Windows (440px: 40px rail + 280px sidebar + 64px gutters + 42px card + 4px pr-1 + 10px scrollbar)
// vs macOS overlay (430px). The fixture frame adds 32px horizontal padding.
const FRAME_PADDING_PX = 32
const CARD_AND_LIST_CHROME_PX = 46

// Row widths corresponding to 600, 720, 760, 860 (above 416px breakpoint), and 1000px windows.
const ROW_WIDTH_600_WIN = 160
const ROW_WIDTH_600_MAC = 170
const ROW_WIDTH_720_WIN = 280
const ROW_WIDTH_760_WIN = 320
const ROW_WIDTH_860_WIN = 420
const ROW_WIDTH_1000_WIN = 560

const LOCALE_DASHBOARD_COPY = {
  fr: {
    settings: {
      shortcuts: {
        dashboardOff: 'Tableau de bord désactivé'
      }
    },
    keybindings: {
      title: {
        '82c1bf448c': 'Afficher/masquer le tableau de bord des agents'
      }
    }
  },
  ja: {
    settings: {
      shortcuts: {
        dashboardOff: 'ダッシュボードはオフ'
      }
    },
    keybindings: {
      title: {
        '82c1bf448c': 'Agent ダッシュボードの切り替え'
      }
    }
  }
} as const

const NOOP = (): void => {}

function buildGroups(options: {
  platform: NodeJS.Platform
  rowCount: 'compact' | 'twenty'
}): ShortcutRowsByGroup[] {
  const dashboard = KEYBINDING_DEFINITIONS.find((def) => def.id === 'dashboard.toggle')
  if (!dashboard) {
    throw new Error('dashboard.toggle must stay registered')
  }

  const extraDefs = KEYBINDING_DEFINITIONS.filter((def) => def.id !== 'dashboard.toggle').slice(
    0,
    options.rowCount === 'twenty' ? 19 : 3
  )

  return [
    {
      title: 'Global',
      rows: [
        {
          item: localizeKeybindingDefinition(dashboard),
          groupTitle: 'Global',
          effective: ['Mod+Alt+Shift+J'],
          modified: true,
          clearOnly: true,
          warnings: []
        },
        ...extraDefs.map((item, index) => ({
          item: localizeKeybindingDefinition(item),
          groupTitle: 'Global',
          effective:
            index === 1
              ? ['Mod+Alt+Shift+C']
              : (item.defaultBindings[options.platform === 'darwin' ? 'darwin' : 'win32'] ?? [
                  'Mod+K'
                ]),
          modified: index === 1,
          clearOnly: false,
          warnings: []
        }))
      ]
    }
  ]
}

function shortcutListFixture(options: {
  rowWidth: number
  locale: 'en' | 'fr' | 'ja'
  platform: NodeJS.Platform
  rowCount?: 'compact' | 'twenty'
  errors?: Partial<Record<KeybindingActionId, string>>
  focusReset?: boolean
}): ComponentFixture {
  return defineFixture({
    width: options.rowWidth + CARD_AND_LIST_CHROME_PX + FRAME_PADDING_PX,
    store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: options.locale } },
    setup: () => {
      if (options.locale !== 'en') {
        i18n.addResourceBundle(
          options.locale,
          'translation',
          LOCALE_DASHBOARD_COPY[options.locale],
          true,
          true
        )
      }
    },
    interact: options.focusReset
      ? (frame) => {
          const resetBtn = frame.querySelector<HTMLButtonElement>('button[aria-describedby]')
          resetBtn?.focus()
        }
      : undefined,
    render: () => {
      // Build inside render so localizeKeybindingDefinition reads the locale seeded by setup().
      const groups = buildGroups({
        platform: options.platform,
        rowCount: options.rowCount ?? 'compact'
      })
      return (
        <div className="settings-view-shell bg-background text-foreground">
          <div className={options.rowCount === 'twenty' ? 'flex h-[320px] flex-col' : undefined}>
            <ShortcutRowsList
              className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto pr-1 scrollbar-sleek"
              groups={groups}
              platform={options.platform}
              errors={options.errors ?? {}}
              disableMemory={{}}
              recordingActionId={null}
              recordingBindingIndex={null}
              onStartRecordingAt={NOOP}
              onAppendBinding={NOOP}
              onCancelRecording={NOOP}
              onCapture={NOOP}
              onClearError={NOOP}
              onRemoveBindingAt={NOOP}
              onResetAction={NOOP}
              onDisableAction={NOOP}
              onEnableAction={NOOP}
            />
          </div>
        </div>
      )
    }
  })
}

export const narrow600EnMac = shortcutListFixture({
  rowWidth: ROW_WIDTH_600_MAC,
  locale: 'en',
  platform: 'darwin'
})

export const narrow600FrMac = shortcutListFixture({
  rowWidth: ROW_WIDTH_600_MAC,
  locale: 'fr',
  platform: 'darwin'
})

export const narrow600JaMac = shortcutListFixture({
  rowWidth: ROW_WIDTH_600_MAC,
  locale: 'ja',
  platform: 'darwin'
})

export const narrow600FrWin = shortcutListFixture({
  rowWidth: ROW_WIDTH_600_WIN,
  locale: 'fr',
  platform: 'win32'
})

export const narrow600JaWin = shortcutListFixture({
  rowWidth: ROW_WIDTH_600_WIN,
  locale: 'ja',
  platform: 'win32'
})

export const narrow600FrFocusWithError = shortcutListFixture({
  rowWidth: ROW_WIDTH_600_WIN,
  locale: 'fr',
  platform: 'win32',
  errors: { 'dashboard.toggle': 'Conflit avec Ouvrir le terminal.' },
  focusReset: true
})

export const medium720FrWin = shortcutListFixture({
  rowWidth: ROW_WIDTH_720_WIN,
  locale: 'fr',
  platform: 'win32'
})

export const medium760FrWin = shortcutListFixture({
  rowWidth: ROW_WIDTH_760_WIN,
  locale: 'fr',
  platform: 'win32'
})

export const standard860FrWin = shortcutListFixture({
  rowWidth: ROW_WIDTH_860_WIN,
  locale: 'fr',
  platform: 'win32'
})

export const standard1000FrWin = shortcutListFixture({
  rowWidth: ROW_WIDTH_1000_WIN,
  locale: 'fr',
  platform: 'win32'
})

export const narrow600TwentyRowsScroll = shortcutListFixture({
  rowWidth: ROW_WIDTH_600_MAC,
  locale: 'fr',
  platform: 'darwin',
  rowCount: 'twenty'
})
