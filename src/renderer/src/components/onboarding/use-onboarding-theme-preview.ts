import { useEffect, useRef, useState } from 'react'
import { applyDocumentTheme } from '@/app-shell/appearance/document-theme'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { StepId } from './use-onboarding-flow-types'

export function useThemeLookBaseline(currentStepId: StepId, settings: GlobalSettings | null) {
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
export function useThemePreview(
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
