import './diagnostics/react-commits/react-devtools-commit-hook-shim'
import './diagnostics/react-commits/react-commit-cascade-observer'
import './assets/main.css'

import { Activity, StrictMode, useEffect, useMemo, useRef } from 'react'
import { PanelBottomClose } from 'lucide-react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { Button } from './components/ui/button'
import { TooltipProvider } from './components/ui/tooltip'
import { ConfirmationDialogProvider } from './components/dismiss/confirmation/confirmation-dialog'
import { RecoverableRenderErrorBoundary } from './components/error-boundaries/RecoverableRenderErrorBoundary'
import { I18nProvider } from './i18n/I18nProvider'
import { applyStartupAppTheme, useAppThemePaint } from './app-shell/appearance/use-app-theme-paint'
import { buildAppFontFamily } from './app-shell/appearance/app-font-family'
import { applyCodeFontSmoothing } from './lib/editor/appearance/code-font-smoothing'
import { useAppStore } from './store/index'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { installOsFileDropCancellationGuard } from './lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from './lib/overlay-interaction/body-overlay-attributes'
import { useReduceVisualEffects } from './hooks/theme/use-reduce-visual-effects'
import { useAppMenuPaste } from './hooks/clipboard/menu/useAppMenuPaste'
import { APP_MENU_PASTE_EVENT } from './lib/clipboard/menu/app-menu-paste'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import { structuredAgentSessionTargetForHost } from './runtime/native-chat/session-ownership/structured-agent-session-owner'
import { ActivityPortalContainer } from './components/ui/activity-portal-container'
import { NativeChatPaneLifetime } from './components/native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatHostOutageOwner } from './components/native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatComposerEditorOwner } from './components/native-chat/composer/editor/native-chat-composer-editor-owner'
import NativeChatView from './components/native-chat/NativeChatView'

const disposeOsFileDropGuard = installOsFileDropCancellationGuard()
import.meta.hot?.dispose(disposeOsFileDropGuard)
const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)

function applyPopoutFonts(settings: GlobalSettings | null): void {
  document.documentElement.style.setProperty(
    '--app-font-family',
    buildAppFontFamily(settings?.appFontFamily)
  )
  applyCodeFontSmoothing(settings?.codeFontSmoothing)
}

let startupSettings: GlobalSettings | null = null
try {
  startupSettings = window.api.settings.getSync()
} catch {
  // Async hydration below remains available if the startup read fails.
}
if (startupSettings) {
  useAppStore.setState({ settings: startupSettings })
}
applyStartupAppTheme(startupSettings)
applyPopoutFonts(startupSettings)

function TabPopoutSettingsSync(): null {
  const settings = useAppStore((state) => state.settings)
  useReduceVisualEffects(settings?.reduceVisualEffects)
  useAppMenuPaste()
  useAppThemePaint()

  useEffect(() => {
    let disposed = false
    void useAppStore.getState().fetchKeybindings()
    const setSettings = (next: GlobalSettings): void => {
      if (!disposed) {
        useAppStore.setState({ settings: next })
      }
    }
    const offChanged = window.api.settings.onChanged((updates) => {
      const current = useAppStore.getState().settings
      if (current) {
        setSettings({ ...current, ...updates })
      }
    })
    void window.api.settings
      .get()
      .then((next) => setSettings(next))
      .catch(() => {})
    return () => {
      disposed = true
      offChanged()
    }
  }, [])

  useEffect(() => {
    applyPopoutFonts(settings)
  }, [settings])

  return null
}

function readTargetFromSearch(): {
  tabId: string
  worktreeId: string
  title: string
  kind: 'chat' | 'terminal'
  agent: AgentType
  executionHostId: string
  sessionId: string | null
  ptyId: string | null
} {
  const params = new URLSearchParams(window.location.search)
  return {
    tabId: params.get('tabId') ?? '',
    worktreeId: params.get('worktreeId') ?? '',
    title: params.get('title') ?? 'Floating Tab',
    kind: params.get('kind') === 'terminal' ? 'terminal' : 'chat',
    agent: (params.get('agent') ?? 'pi') as AgentType,
    executionHostId: params.get('executionHostId') ?? LOCAL_EXECUTION_HOST_ID,
    sessionId: params.get('sessionId'),
    ptyId: params.get('ptyId')
  }
}

function FloatingTerminalView({ ptyId }: { ptyId: string }): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const container = hostRef.current
    if (!container) {
      return
    }
    const term = new XTerm({ convertEol: true, cursorBlink: true, fontSize: 13 })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)
    fit.fit()
    window.api.pty.resize(ptyId, term.cols, term.rows)

    void window.api.pty
      .getMainBufferSnapshot(ptyId)
      .then((snapshot) => {
        if (snapshot?.data) {
          term.write(snapshot.data)
        }
      })
      .catch(() => undefined)

    const offData = window.api.pty.onData((payload) => {
      if (payload.id === ptyId && payload.data) {
        term.write(payload.data)
      }
    })
    const onInput = term.onData((data) => {
      window.api.pty.write(ptyId, data, 'driving')
    })
    const observer = new ResizeObserver(() => {
      fit.fit()
      window.api.pty.resize(ptyId, term.cols, term.rows)
    })
    observer.observe(container)
    const onAppMenuPaste = (event: Event): void => {
      if (!container.contains(document.activeElement)) {
        return
      }
      event.preventDefault()
      void window.api.ui
        .readClipboardText()
        .then((text) => {
          if (text) {
            term.paste(text)
          }
        })
        .catch(() => undefined)
    }
    window.addEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
    term.focus()

    return () => {
      window.removeEventListener(APP_MENU_PASTE_EVENT, onAppMenuPaste)
      observer.disconnect()
      onInput.dispose()
      offData()
      term.dispose()
    }
  }, [ptyId])

  return <div ref={hostRef} className="h-full w-full p-2" />
}

function TabPopoutShell(): React.JSX.Element {
  const target = readTargetFromSearch()
  const runtimeTarget = useMemo(
    () =>
      structuredAgentSessionTargetForHost(target.executionHostId) ??
      structuredAgentSessionTargetForHost(LOCAL_EXECUTION_HOST_ID),
    [target.executionHostId]
  )

  useEffect(() => {
    document.title = target.title
  }, [target.title])

  const handleDock = (): void => {
    if (target.tabId) {
      void window.api?.tabPopout?.dock(target.tabId)
    }
  }

  return (
    <div className="flex h-screen w-screen flex-col bg-background text-foreground">
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{target.title}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {target.kind === 'chat' ? 'Agent Chat' : 'Terminal'}
          </span>
        </div>
        <Button size="sm" variant="outline" onClick={handleDock} disabled={!target.tabId}>
          <PanelBottomClose className="mr-1.5 size-3.5" />
          Dock to main window
        </Button>
      </header>
      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        <RecoverableRenderErrorBoundary
          boundaryId="tab-popout.content"
          surface="dashboard-popout"
          title="Floating tab hit an error."
          description="The floating tab could not finish rendering. Retry to remount it, or dock it back to the main window."
        >
          {target.kind === 'chat' && target.sessionId && runtimeTarget ? (
            <NativeChatPaneLifetime key={`${target.executionHostId}:${target.sessionId}`} isVisible>
              <NativeChatHostOutageOwner target={runtimeTarget}>
                <NativeChatComposerEditorOwner>
                  <ActivityPortalContainer visible>
                    <Activity mode="visible">
                      <NativeChatView
                        mode="structured"
                        tabId={target.tabId}
                        sessionId={target.sessionId}
                        agent={target.agent}
                        isVisible
                        isFocusedGroup
                        target={runtimeTarget}
                      />
                    </Activity>
                  </ActivityPortalContainer>
                </NativeChatComposerEditorOwner>
              </NativeChatHostOutageOwner>
            </NativeChatPaneLifetime>
          ) : target.kind === 'terminal' && target.ptyId ? (
            <FloatingTerminalView ptyId={target.ptyId} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
              <p className="font-medium text-foreground">{target.title}</p>
              <p>
                {target.sessionId
                  ? `Session ${target.sessionId} is detached in this window.`
                  : `Tab ${target.tabId} is detached in this window.`}
              </p>
            </div>
          )}
        </RecoverableRenderErrorBoundary>
      </main>
    </div>
  )
}

const rootElement = document.getElementById('root')
if (rootElement) {
  getOrCreateRendererRoot(rootElement).render(
    <StrictMode>
      <I18nProvider>
        <TooltipProvider>
          <ConfirmationDialogProvider>
            <TabPopoutSettingsSync />
            <TabPopoutShell />
          </ConfirmationDialogProvider>
        </TooltipProvider>
      </I18nProvider>
    </StrictMode>
  )
}
