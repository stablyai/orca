import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { readPrefersReducedTransparency } from '@/hooks/theme/use-reduce-visual-effects'
import { useAppStore } from '@/store/index'
import {
  markWallpaperHintShown,
  readWallpaperHintShown,
  themeSelectionApplied,
  wallpaperBlockers,
  wallpaperHintStorage,
  WALLPAPER_PREVIEW_OPACITY,
  type ThemeSelection,
  type WallpaperBlockers
} from './theme-wallpaper-hint'

const HINT_TOAST_ID = 'theme-wallpaper-hint'
// Long enough to read and choose; "Not now" also dismisses it, and it never shows again.
const HINT_DURATION_MS = 15_000

function ThemeWallpaperHintCard({
  blockers,
  onClose
}: {
  blockers: WallpaperBlockers
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const currentOpacity = useAppStore((s) => s.settings?.terminalBackgroundOpacity ?? 1)
  const [preview, setPreview] = useState<{ previous: number | undefined } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [visible, setVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  )
  // Why: the opacity control stays editable while the toast is open; Undo must not clobber a newer value.
  const previewOwnsOpacity = preview !== null && currentOpacity === WALLPAPER_PREVIEW_OPACITY
  useEffect(() => {
    const onVisibilityChange = (): void => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [])
  // Why own timer: sonner's duration would dismiss mid-preview and strand the lowered opacity.
  // Hidden time does not count, so a minimized window never uses up the one-time hint.
  useEffect(() => {
    if (preview !== null || hovered || !visible) {
      return
    }
    const timer = setTimeout(onClose, HINT_DURATION_MS)
    return () => clearTimeout(timer)
  }, [preview, hovered, visible, onClose])
  const title = preview
    ? t('components.themeWallpaperHint.shownTitle', 'Wallpaper shown')
    : blockers.opacity && blockers.effects
      ? t(
          'components.themeWallpaperHint.hiddenByBoth',
          'Theme applied. Your background opacity and Reduce Visual Effects hide the wallpaper.'
        )
      : blockers.opacity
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
        'Background Opacity is now {{opacity}}. Undo puts your old value back.',
        { opacity: String(WALLPAPER_PREVIEW_OPACITY) }
      )
    : blockers.opacity && blockers.effects
      ? t(
          'components.themeWallpaperHint.bothBody',
          'Turn off Reduce Visual Effects, in Orca or your system’s reduced-transparency setting, and lower Background Opacity below 1 to see it. Nothing else changed.'
        )
      : blockers.effects
        ? t(
            'components.themeWallpaperHint.effectsBody',
            'Turn off Reduce Visual Effects, in Orca or your system’s reduced-transparency setting, to see it. Nothing else changed.'
          )
        : t(
            'components.themeWallpaperHint.opacityBody',
            'The image only shows through translucent terminals and chats. Nothing else changed.'
          )

  const showWallpaper = (): void => {
    if (busy) {
      return
    }
    const store = useAppStore.getState()
    const previous = store.settings?.terminalBackgroundOpacity
    setBusy(true)
    setFailed(false)
    void Promise.resolve(
      store.updateSettingsOrThrow({ terminalBackgroundOpacity: WALLPAPER_PREVIEW_OPACITY })
    )
      .then(() => setPreview({ previous }))
      .catch(() => setFailed(true))
      .finally(() => setBusy(false))
  }

  const undo = (): void => {
    if (busy) {
      return
    }
    if (!previewOwnsOpacity) {
      onClose()
      return
    }
    const previous = preview?.previous
    setBusy(true)
    setFailed(false)
    void Promise.resolve(
      useAppStore.getState().updateSettingsOrThrow({ terminalBackgroundOpacity: previous ?? 1 })
    )
      .then(onClose)
      .catch(() => setFailed(true))
      .finally(() => setBusy(false))
  }

  const openAppearanceSettings = (): void => {
    const store = useAppStore.getState()
    store.openSettingsPage()
    store.openSettingsTarget({ pane: 'appearance', repoId: null })
    onClose()
  }

  return (
    <div
      data-toast-card
      data-theme-wallpaper-hint
      role="status"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="flex w-[min(380px,calc(100vw-96px))] max-w-full flex-col gap-2.5 rounded-lg border border-(--notice-border) bg-popover px-4 py-3.5 text-sm leading-5 text-popover-foreground shadow-notice"
    >
      <div className="min-w-0">
        <p className="text-sm leading-5 font-semibold text-popover-foreground [overflow-wrap:anywhere]">
          {title}
        </p>
        <p className="mt-0.5 text-[13px] leading-[1.45] text-(--notice-description) [overflow-wrap:anywhere]">
          {body}
        </p>
        {failed ? (
          <p role="alert" className="mt-1 text-[13px] text-destructive">
            {t(
              'components.themeWallpaperHint.updateFailed',
              'Couldn’t change Background Opacity. Try again.'
            )}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {preview ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !previewOwnsOpacity}
            onClick={undo}
          >
            {t('components.themeWallpaperHint.undo', 'Undo')}
          </Button>
        ) : blockers.opacity && !blockers.effects ? (
          // Why not with effects on: lowering opacity alone still leaves the image hidden.
          <Button type="button" variant="default" size="sm" disabled={busy} onClick={showWallpaper}>
            {t('components.themeWallpaperHint.showWallpaper', 'Show wallpaper')}
          </Button>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={openAppearanceSettings}>
          {t('components.themeWallpaperHint.openAppearanceSettings', 'Open appearance settings')}
        </Button>
        {preview ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            {t('components.themeWallpaperHint.keep', 'Keep')}
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('components.themeWallpaperHint.notNow', 'Not now')}
          </Button>
        )}
      </div>
    </div>
  )
}

export function showThemeWallpaperHintToast(blockers: WallpaperBlockers): void {
  const onClose = (): void => {
    toast.dismiss(HINT_TOAST_ID)
  }
  toast.custom(() => <ThemeWallpaperHintCard blockers={blockers} onClose={onClose} />, {
    id: HINT_TOAST_ID,
    // The card runs its own timer so a preview keeps Undo on screen until the user is done.
    duration: Infinity,
    closeButton: false,
    dismissible: true
  })
}

/**
 * Shows the one-time wallpaper hint at the moment a user applies a wallpaper theme that its
 * current background opacity (or Reduce Visual Effects) hides. Only a user's theme or mode pick
 * counts — a system-following dark/light flip leaves the selection unchanged, so it never
 * prompts — and startup takes the restored theme as the baseline. Color-only themes and terminal
 * palettes have no background and are skipped.
 */
export function useThemeWallpaperHint(args: {
  loaded: boolean
  dark: boolean
  hasWallpaper: boolean
  backgroundOpacity: number
  reduceEffects: boolean
}): void {
  const { loaded, dark, hasWallpaper, backgroundOpacity, reduceEffects } = args
  const theme = useAppStore((s) => s.settings?.theme ?? null)
  const pluginAppThemeLight = useAppStore((s) => s.settings?.pluginAppThemeLight ?? null)
  const pluginAppThemeDark = useAppStore((s) => s.settings?.pluginAppThemeDark ?? null)
  // undefined until the first loaded selection is seen, so a restored theme is the baseline, not an apply.
  const seenSelectionRef = useRef<ThemeSelection | undefined>(undefined)
  useEffect(() => {
    if (!loaded || theme === null) {
      return
    }
    const next: ThemeSelection = { theme, pluginAppThemeLight, pluginAppThemeDark, dark }
    const prev = seenSelectionRef.current
    seenSelectionRef.current = next
    if (prev === undefined || !themeSelectionApplied(prev, next)) {
      return
    }
    const storage = wallpaperHintStorage()
    if (storage && readWallpaperHintShown(storage)) {
      return
    }
    const blockers = wallpaperBlockers({
      hasWallpaper,
      backgroundOpacity,
      reduceVisualEffects: reduceEffects,
      prefersReducedTransparency: readPrefersReducedTransparency()
    })
    if (blockers === null) {
      return
    }
    if (storage) {
      markWallpaperHintShown(storage)
    }
    showThemeWallpaperHintToast(blockers)
  }, [
    loaded,
    dark,
    theme,
    pluginAppThemeLight,
    pluginAppThemeDark,
    hasWallpaper,
    backgroundOpacity,
    reduceEffects
  ])
}
