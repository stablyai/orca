// Profile switching no longer requires a full app restart; the switcher is always enabled.
export function isMultiProfileUiEnabled(_env?: NodeJS.ProcessEnv): boolean {
  return true
}
