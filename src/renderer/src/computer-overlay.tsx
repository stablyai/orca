import './assets/renderer.css'
import { StrictMode, useEffect, useState } from 'react'
import { applyDocumentTheme } from './app-shell/appearance/document-theme'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { ComputerOverlay } from './components/computer-overlay/ComputerOverlay'
import { createOverlayHover } from './components/computer-overlay/computer-overlay-hover'
import { setRendererUiLanguage } from './i18n/i18n'
import { TranslationScopeProvider } from './i18n/translation-scope-provider'
import type { UiLanguage } from '#shared/i18n/ui-language'
import {
  IDLE_COMPUTER_OVERLAY_STATE,
  type ComputerOverlayApi,
  type ComputerOverlayState
} from '#shared/computer/computer-overlay-types'

// The overlay's own small preload exposes this; the app's `window.api` is not loaded here.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: computer-overlay.ts in preload sets this to a ComputerOverlayApi.
const overlayApi = (window as unknown as { computerOverlay?: ComputerOverlayApi }).computerOverlay

applyDocumentTheme('system', { disableTransitions: false })
// Why: the window is see-through; the app canvas color would hide the screen under it.
for (const element of [document.documentElement, document.body]) {
  element.style.background = 'transparent'
}

const hover = createOverlayHover((value) => overlayApi?.send({ type: 'interactive', value }))

function ComputerOverlayRoot(): React.JSX.Element | null {
  const [state, setState] = useState<ComputerOverlayState>(IDLE_COMPUTER_OVERLAY_STATE)
  useEffect(() => overlayApi?.onState(setState), [])
  const language = state.language
  useEffect(() => {
    if (language) {
      // An unknown or unloadable language leaves the English copy in place.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main sends its own resolved UI language; an unsupported value resolves to English.
      void setRendererUiLanguage(language as UiLanguage).catch(() => {})
    }
  }, [language])
  return (
    <TranslationScopeProvider>
      <ComputerOverlay
        state={state}
        onAction={(action) => overlayApi?.send(action)}
        hover={hover}
      />
    </TranslationScopeProvider>
  )
}

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Computer overlay root element not found.')
}
getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <ComputerOverlayRoot />
  </StrictMode>
)
