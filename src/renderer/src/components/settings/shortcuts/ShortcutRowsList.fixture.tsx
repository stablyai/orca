import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { i18n, setRendererUiLanguage } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { KEYBINDING_DEFINITIONS } from '#shared/keybindings/definitions'
import type { KeybindingActionId } from '#shared/keybindings/types'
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

// ShortcutKeyCombo chooses adjacent glyphs vs '+' separators from navigator.userAgent.
const PLATFORM_USER_AGENTS: Record<'darwin' | 'win32', string> = {
  darwin: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  win32: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
}

// Only the new dashboardOff key is absent from the bundled fr/ja catalogs until catalog sync runs.
const LOCALE_DASHBOARD_OFF: Record<'fr' | 'ja', string> = {
  fr: 'Tableau de bord désactivé',
  ja: 'ダッシュボードはオフ'
}

const MAX_COMMIT_POLL_FRAMES = 12
const NOOP = (): void => {}
const EMPTY_ERRORS: Partial<Record<KeybindingActionId, string>> = {}
const EMPTY_DISABLE_MEMORY: Partial<Record<KeybindingActionId, string[]>> = {}
const EMPTY_TERMINAL_FIRST_EXCEPTIONS: readonly KeybindingActionId[] = []

let activeInteractController: AbortController | null = null

function waitForAnimationFrame(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const rafId = requestAnimationFrame(() => resolve())
    signal.addEventListener(
      'abort',
      () => {
        cancelAnimationFrame(rafId)
        resolve()
      },
      { once: true }
    )
  })
}

function ensureDashboardOffTranslation(locale: 'en' | 'fr' | 'ja'): void {
  if (
    locale !== 'en' &&
    !i18n.getResource(locale, 'translation', 'settings.shortcuts.dashboardOff')
  ) {
    i18n.addResourceBundle(
      locale,
      'translation',
      { settings: { shortcuts: { dashboardOff: LOCALE_DASHBOARD_OFF[locale] } } },
      true,
      false
    )
  }
}

function buildGroups(options: {
  platform: NodeJS.Platform
  rowCount: 'compact' | 'twenty'
  groupTitle: string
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
      title: options.groupTitle,
      rows: [
        {
          item: localizeKeybindingDefinition(dashboard),
          groupTitle: options.groupTitle,
          effective: ['Mod+Alt+Shift+J'],
          modified: true,
          clearOnly: true,
          warnings: []
        },
        ...extraDefs.map((item, index) => ({
          item: localizeKeybindingDefinition(item),
          groupTitle: options.groupTitle,
          // Include a second long chord on row 2 so narrow fixtures cover ShortcutBindingSubRow wrapping and 4-icon controls.
          effective:
            index === 1
              ? ['Mod+Alt+Shift+K', 'Mod+Alt+Shift+C']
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

function ShortcutRowsFixtureView({
  platform,
  locale,
  rowCount,
  errors
}: {
  platform: NodeJS.Platform
  locale: 'en' | 'fr' | 'ja'
  rowCount: 'compact' | 'twenty'
  errors: Partial<Record<KeybindingActionId, string>>
}): React.JSX.Element {
  const t = useTranslate()
  const [appliedPlatform, setAppliedPlatform] = useState<NodeJS.Platform | null>(null)

  useEffect(() => {
    const previousDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
    const userAgent =
      platform === 'darwin' ? PLATFORM_USER_AGENTS.darwin : PLATFORM_USER_AGENTS.win32
    Object.defineProperty(navigator, 'userAgent', {
      value: userAgent,
      configurable: true
    })
    setAppliedPlatform(platform)

    return () => {
      activeInteractController?.abort()
      if (previousDescriptor) {
        Object.defineProperty(navigator, 'userAgent', previousDescriptor)
      } else {
        Reflect.deleteProperty(navigator, 'userAgent')
      }
    }
  }, [platform])

  useEffect(() => {
    if (locale !== 'en' && i18n.language === locale) {
      ensureDashboardOffTranslation(locale)
    }
  }, [locale, t])

  // Recompute inside React render so titles localize reactively once I18nProvider loads the catalog.
  const groups = useMemo(
    () =>
      buildGroups({
        platform,
        rowCount,
        groupTitle: t('keybindings.group.global', 'Global')
      }),
    [platform, rowCount, t]
  )

  return (
    <div className="settings-view-shell bg-background text-foreground">
      <div className={rowCount === 'twenty' ? 'flex h-[320px] flex-col' : undefined}>
        {appliedPlatform === platform ? (
          <ShortcutRowsList
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto pr-1 scrollbar-sleek"
            groups={groups}
            platform={platform}
            terminalShortcutPolicy="orca-first"
            terminalFirstShortcutExceptions={EMPTY_TERMINAL_FIRST_EXCEPTIONS}
            onToggleTerminalException={NOOP}
            errors={errors}
            disableMemory={EMPTY_DISABLE_MEMORY}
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
        ) : null}
      </div>
    </div>
  )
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
    interact: async (frame) => {
      activeInteractController?.abort()
      const controller = new AbortController()
      activeInteractController = controller
      const { signal } = controller
      const isCancelled = (): boolean => signal.aborted || !frame.isConnected

      try {
        await setRendererUiLanguage(options.locale)
        if (isCancelled()) {
          return
        }
        ensureDashboardOffTranslation(options.locale)

        // Wait for React to commit the localized SettingsGroup remount and paint before focusing Reset.
        const expectedStatusText =
          options.locale === 'en' ? 'Dashboard is off' : LOCALE_DASHBOARD_OFF[options.locale]
        for (let frameCount = 0; frameCount < MAX_COMMIT_POLL_FRAMES; frameCount += 1) {
          if (isCancelled()) {
            return
          }
          const hasLocalizedStatus = frame.textContent?.includes(expectedStatusText) ?? false
          const resetBtn = frame.querySelector<HTMLButtonElement>('button[aria-describedby]')
          if (hasLocalizedStatus && resetBtn?.isConnected) {
            break
          }
          await waitForAnimationFrame(signal)
        }

        await waitForAnimationFrame(signal)
        if (isCancelled()) {
          return
        }
        await waitForAnimationFrame(signal)
        if (isCancelled()) {
          return
        }

        if (options.focusReset) {
          const resetBtn = frame.querySelector<HTMLButtonElement>('button[aria-describedby]')
          if (resetBtn?.isConnected) {
            resetBtn.focus()
          }
        }
      } finally {
        if (activeInteractController === controller) {
          activeInteractController = null
        }
      }
    },
    render: () => (
      <ShortcutRowsFixtureView
        platform={options.platform}
        locale={options.locale}
        rowCount={options.rowCount ?? 'compact'}
        errors={options.errors ?? EMPTY_ERRORS}
      />
    )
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
