import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '../../components/ui/button'
import { useTranslate } from '../../i18n/use-translate'
import { readPrefersReducedTransparency } from '../../hooks/theme/use-reduce-visual-effects'
import { useAppStore } from '../../store/index'
import {
  markWallpaperHintShown,
  readWallpaperHintShown,
  wallpaperHiddenReason,
  wallpaperHintStorage,
  WALLPAPER_PREVIEW_OPACITY,
  type WallpaperHiddenReason
} from './theme-wallpaper-hint'

const HINT_TOAST_ID = 'theme-wallpaper-hint'
// Long enough to read and choose; "Not now" also dismisses it, and it never shows again.
const HINT_DURATION_MS = 15_000

function ThemeWallpaperHintCard({
  reason,
  onClose
}: {
  reason: WallpaperHiddenReason
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [preview, setPreview] = useState<{ previous: number | undefined } | null>(null)
  const title = preview
    ? t('components.themeWallpaperHint.shownTitle', 'Wallpaper shown')
    : reason === 'opacity'
      ? t(
          'components.themeWallpaperHint.hiddenByOpacity',
          'Theme applied. Your current background opacity hides the wallpaper.'
        )
      : t(
          'components.themeWallpaperHint.hiddenByEffects',
          'Theme applied. Reduce Visual Effects hides the wallpaper.'
        )
  const body = preview
    ? t(
        'components.themeWallpaperHint.shownBody',
        'Background Opacity is now {{value0}}. Undo puts your old value back.',
        { value0: String(WALLPAPER_PREVIEW_OPACITY) }
      )
    : reason === 'effects'
      ? t(
          'components.themeWallpaperHint.effectsBody',
          'Turn off Reduce Visual Effects to see it. Nothing else changed.'
        )
      : t(
          'components.themeWallpaperHint.opacityBody',
          'The image only shows through translucent terminals and chats. Nothing else changed.'
        )

  const showWallpaper = (): void => {
    const store = useAppStore.getState()
    const previous = store.settings?.terminalBackgroundOpacity
    void Promise.resolve(
      store.updateSettings({ terminalBackgroundOpacity: WALLPAPER_PREVIEW_OPACITY })
    ).then(() => setPreview({ previous }))
  }

  const undo = (): void => {
    const previous = preview?.previous
    void Promise.resolve(
      useAppStore.getState().updateSettings({ terminalBackgroundOpacity: previous ?? 1 })
    ).then(onClose)
  }

  const openAppearanceSettings = (): void => {
    const store = useAppStore.getState()
    store.openSettingsPage()
    store.openSettingsTarget({ pane: 'terminal', repoId: null })
    onClose()
  }

  return (
    <div
      data-toast-card
      data-theme-wallpaper-hint
      role="status"
      className="flex w-[min(380px,calc(100vw-96px))] max-w-full flex-col gap-2.5 rounded-lg border border-(--notice-border) bg-popover px-4 py-3.5 text-sm leading-5 text-popover-foreground shadow-notice"
    >
      <div className="min-w-0">
        <p className="text-sm leading-5 font-semibold text-popover-foreground [overflow-wrap:anywhere]">
          {title}
        </p>
        <p className="mt-0.5 text-[13px] leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]">
          {body}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {preview ? (
          <Button type="button" variant="outline" size="sm" onClick={undo}>
            {t('components.themeWallpaperHint.undo', 'Undo')}
          </Button>
        ) : (
          <>
            {reason === 'opacity' ? (
              <Button type="button" variant="default" size="sm" onClick={showWallpaper}>
                {t('components.themeWallpaperHint.showWallpaper', 'Show wallpaper')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={openAppearanceSettings}>
              {t(
                'components.themeWallpaperHint.openAppearanceSettings',
                'Open appearance settings'
              )}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t('components.themeWallpaperHint.notNow', 'Not now')}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

export function showThemeWallpaperHintToast(reason: WallpaperHiddenReason): void {
  const onClose = (): void => {
    toast.dismiss(HINT_TOAST_ID)
  }
  toast.custom(() => <ThemeWallpaperHintCard reason={reason} onClose={onClose} />, {
    id: HINT_TOAST_ID,
    duration: HINT_DURATION_MS,
    closeButton: false,
    dismissible: true
  })
}

/**
 * Shows the one-time wallpaper hint at the moment a user applies a wallpaper theme that its
 * current background opacity (or Reduce Visual Effects) hides. Only a theme change after the
 * list loaded counts, so startup and unrelated settings writes never prompt; color-only themes
 * and terminal palettes have no background and are skipped.
 */
export function useThemeWallpaperHint(args: {
  loaded: boolean
  themeId: string | null
  hasWallpaper: boolean
  backgroundOpacity: number | undefined
  reduceEffects: boolean
}): void {
  const { loaded, themeId, hasWallpaper, backgroundOpacity, reduceEffects } = args
  // undefined until the first loaded theme is seen, so a restored theme is the baseline, not an apply.
  const seenThemeRef = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!loaded) {
      return
    }
    if (seenThemeRef.current === undefined) {
      seenThemeRef.current = themeId
      return
    }
    if (themeId === seenThemeRef.current) {
      return
    }
    seenThemeRef.current = themeId
    if (themeId === null) {
      return
    }
    const storage = wallpaperHintStorage()
    if (storage && readWallpaperHintShown(storage)) {
      return
    }
    const reason = wallpaperHiddenReason({
      hasWallpaper,
      backgroundOpacity,
      reduceVisualEffects: reduceEffects,
      prefersReducedTransparency: readPrefersReducedTransparency()
    })
    if (reason === null) {
      return
    }
    if (storage) {
      markWallpaperHintShown(storage)
    }
    showThemeWallpaperHintToast(reason)
  }, [loaded, themeId, hasWallpaper, backgroundOpacity, reduceEffects])
}
