import { useCallback, useEffect, useRef, useState } from 'react'
import { applyDocumentTheme } from '@/app-shell/appearance/document-theme'
import { resolvePaintedTheme } from '@/app-shell/appearance/terminal-app-theme'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useArrivingSettings } from './onboarding-settings-hydration'
import type { StepId } from './use-onboarding-flow-types'

function useThemeLookBaseline(currentStepId: StepId, settings: GlobalSettings | null) {
  // Why per entry: "Set up later" keeps the look the user arrived with, and each pick
  // replaces only its own mode's slot from here.
  const [themeLookBaseline, setThemeLookBaseline] = useState<GlobalSettings | null>(null)
  if (currentStepId !== 'theme' && themeLookBaseline) {
    setThemeLookBaseline(null)
  } else if (currentStepId === 'theme' && settings && !themeLookBaseline) {
    setThemeLookBaseline(settings)
  }

  return [themeLookBaseline, setThemeLookBaseline] as const
}

/** Paints the previewed theme; the returned ref holds the saved one to restore on close. */
function useThemePreview(
  paintedTheme: GlobalSettings['theme'],
  previewTheme: GlobalSettings['theme']
) {
  // Unmount-only restoration needs the latest painted theme without rerunning on settings changes;
  // painted, because Match Terminal can paint the mode the setting doesn't ask for.
  const paintedThemeRef = useRef<GlobalSettings['theme']>(paintedTheme)
  useEffect(() => {
    paintedThemeRef.current = paintedTheme
  }, [paintedTheme])
  useEffect(() => {
    applyDocumentTheme(previewTheme)
  }, [previewTheme])
  return paintedThemeRef
}

export type OnboardingThemeChoice = ReturnType<typeof useOnboardingThemeChoice>

/** The theme being tried out: shown at once, saved by Continue, undone by leaving. */
export function useOnboardingThemeChoice(settings: GlobalSettings | null, currentStepId: StepId) {
  const [theme, setTheme] = useState<GlobalSettings['theme']>(settings?.theme ?? 'dark')
  const interactedRef = useRef(false)
  const arriving = useArrivingSettings(settings)
  if (arriving && !interactedRef.current && theme !== arriving.theme) {
    setTheme(arriving.theme)
  }
  const pickTheme = useCallback((value: GlobalSettings['theme']) => {
    interactedRef.current = true
    setTheme(value)
  }, [])

  // React can't track the system's light or dark mode: a compiled hook would keep the old answer, and the ref read above keeps this one uncompiled.
  const paintedTheme = resolvePaintedTheme(settings, settings?.theme ?? 'dark')
  const [lookBaseline, setLookBaseline] = useThemeLookBaseline(currentStepId, settings)
  const previewTheme = resolvePaintedTheme(settings, theme)
  const paintedThemeRef = useThemePreview(paintedTheme, previewTheme)
  const setLifecycleRootRef = useCallback(
    (node: HTMLElement | null): void => {
      if (node === null) {
        applyDocumentTheme(paintedThemeRef.current)
      }
    },
    [paintedThemeRef]
  )

  return {
    theme,
    pickTheme,
    /** Undoes a pick without counting as one. */
    putThemeBack: setTheme,
    lookBaseline,
    setLookBaseline,
    setLifecycleRootRef
  }
}
