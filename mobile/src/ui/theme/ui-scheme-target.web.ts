import type { MobileColorScheme } from '../../theme/mobile-theme'

// The page's stylesheet keys its dark values on this attribute; the shell, not the WebView's
// prefers-color-scheme, owns the scheme.
export function setUiSchemeTarget(scheme: MobileColorScheme): void {
  document.documentElement.dataset.orcaScheme = scheme
}
