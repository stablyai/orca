/** Quibo shell is dark-only; force the terminal palette to match so light settings cannot paint a white block. */
export function resolveQuiboTerminalPaneSettings<T extends { theme: 'system' | 'dark' | 'light' }>(
  storeSettings: T | null,
  useQuiboShell: boolean
): T | null {
  if (storeSettings && storeSettings.theme !== 'dark' && useQuiboShell) {
    return { ...storeSettings, theme: 'dark' }
  }
  return storeSettings
}
