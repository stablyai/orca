type WindowApi = typeof window.api

let prefetchedSettings: ReturnType<WindowApi['settings']['get']> | null = null
let prefetchedUi: ReturnType<WindowApi['ui']['get']> | null = null
let prefetchedOnboarding: ReturnType<WindowApi['onboarding']['get']> | null = null
let prefetchedKeybindings: ReturnType<NonNullable<WindowApi['keybindings']>['get']> | null = null

/** Overlap read-only startup IPCs with initial React mount before useAppStartupHydration runs. */
export function prefetchStartupReadOnlyIpc(): void {
  const api = typeof window !== 'undefined' ? window.api : undefined
  if (!api) {
    return
  }
  if (!prefetchedSettings && api.settings?.get) {
    prefetchedSettings = api.settings.get()
    prefetchedSettings.catch(() => {})
  }
  if (!prefetchedUi && api.ui?.get) {
    prefetchedUi = api.ui.get()
    prefetchedUi.catch(() => {})
  }
  if (!prefetchedOnboarding && api.onboarding?.get) {
    prefetchedOnboarding = api.onboarding.get()
    prefetchedOnboarding.catch(() => {})
  }
  if (!prefetchedKeybindings && api.keybindings?.get) {
    prefetchedKeybindings = api.keybindings.get()
    prefetchedKeybindings.catch(() => {})
  }
}

export function consumePrefetchedSettingsGet(): ReturnType<WindowApi['settings']['get']> {
  const pending = prefetchedSettings
  prefetchedSettings = null
  return pending ?? window.api.settings.get()
}

export function consumePrefetchedUiGet(): ReturnType<WindowApi['ui']['get']> {
  const pending = prefetchedUi
  prefetchedUi = null
  return pending ?? window.api.ui.get()
}

export function consumePrefetchedOnboardingGet(): ReturnType<WindowApi['onboarding']['get']> {
  const pending = prefetchedOnboarding
  prefetchedOnboarding = null
  return pending ?? window.api.onboarding.get()
}

export function consumePrefetchedKeybindingsGet(): ReturnType<
  NonNullable<WindowApi['keybindings']>['get']
> {
  const pending = prefetchedKeybindings
  prefetchedKeybindings = null
  return pending ?? window.api.keybindings!.get()
}
