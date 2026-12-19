import { holdNativeChatMcpAppViewRow } from './native-chat-mcp-app-lifted-views'
import { Minimize2 } from 'lucide-react'
import { hasCustomTitleBar, hasMacTrafficLights } from '@/app-shell/chrome/app-window-chrome'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useLayoutEffect, useContext, type RefObject, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { NativeChatMcpAppRef } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { NativeChatMcpAppChatContext } from './native-chat-mcp-app-chat'
import { MCP_APP_FULLSCREEN_SUPPORTED } from './mcp-app-frame-extras'
import type { McpAppDisplayMode } from './mcp-app-host-extras'

export function McpAppPresentation({
  app,
  notice,
  children,
  boxRef,
  themeScope,
  displayMode,
  confirming,
  setDisplayMode,
  height,
  onCollapse
}: {
  app: NativeChatMcpAppRef
  notice?: string
  children: ReactNode
  boxRef: RefObject<HTMLDivElement | null>
  themeScope: RefObject<Element | null>
  displayMode: McpAppDisplayMode
  confirming: boolean
  setDisplayMode: (mode: McpAppDisplayMode) => void
  height: number
  onCollapse: () => void
}): React.JSX.Element {
  const chat = useContext(NativeChatMcpAppChatContext)
  const t = useTranslate()
  const windowFullScreen = useAppStoreKey('isFullScreen')
  const lifted = displayMode !== 'inline'
  const visible = lifted && !confirming
  const fullscreen = displayMode === 'fullscreen'
  const pip = displayMode === 'pip'
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!lifted || !box) {
      return
    }
    return holdNativeChatMcpAppViewRow(box)
  }, [lifted, boxRef])
  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setDisplayMode('inline')
      }
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [visible, setDisplayMode])
  // The box joins the top layer for full screen, so the frame keeps its parent and never reloads.
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || !MCP_APP_FULLSCREEN_SUPPORTED) {
      return
    }
    if (visible !== box.matches(':popover-open')) {
      if (visible) {
        box.showPopover()
      } else {
        box.hidePopover()
      }
    }
  }, [visible, displayMode, boxRef])

  const reserveMacTrafficLights = hasMacTrafficLights && !windowFullScreen
  const exitLabel = pip
    ? t('components.native-chat.mcpApp.back', 'Back to chat')
    : t('components.native-chat.mcpApp.exitFullscreen', 'Exit full screen')
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 text-xs text-chat-foreground-faint">
        <span className="min-w-0 flex-1 truncate">
          {app.server} · {app.tool}
        </span>
        {!lifted && MCP_APP_FULLSCREEN_SUPPORTED && !chat?.awaitingUser ? (
          <>
            <Button variant="ghost" size="xs" onClick={() => setDisplayMode('pip')}>
              {t('components.native-chat.mcpApp.float', 'Float')}
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setDisplayMode('fullscreen')}>
              {t('components.native-chat.mcpApp.enlarge', 'Enlarge')}
            </Button>
          </>
        ) : null}
        {!lifted ? (
          <Button variant="ghost" size="xs" onClick={onCollapse}>
            {t('components.native-chat.mcpApp.collapse', 'Collapse')}
          </Button>
        ) : null}
      </div>
      {!lifted && notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}
      <div
        // Holds the inline height while the app is full screen, so the transcript doesn't jump.
        // Content-box keeps the frame at the height the app reported.
        className={cn(
          'w-full overflow-hidden',
          app.prefersBorder === true && 'box-content rounded-lg border border-border'
        )}
        style={{ height }}
      >
        <div
          ref={boxRef}
          {...(MCP_APP_FULLSCREEN_SUPPORTED
            ? {
                popover: pip ? ('manual' as const) : ('auto' as const),
                // Escape and a press outside close the popover without React.
                onToggle: (event: React.ToggleEvent<HTMLDivElement>) => {
                  if (
                    !confirming &&
                    event.newState === 'closed' &&
                    !event.currentTarget.matches(':popover-open')
                  ) {
                    setDisplayMode('inline')
                  }
                }
              }
            : {})}
          className={cn(
            'size-full overflow-hidden',
            pip
              ? 'fixed inset-auto right-3 top-16 m-0 flex h-80 max-h-[60dvh] w-96 max-w-[90dvw] flex-col rounded-lg border border-border bg-background p-0 shadow-lg'
              : fullscreen
                ? 'fixed inset-0 m-0 flex h-dvh max-h-none w-dvw max-w-none flex-col border-0 bg-background p-0'
                : 'static! block! m-0 border-0 bg-transparent p-0 text-inherit'
          )}
        >
          {lifted ? (
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3 text-sm">
              {fullscreen && reserveMacTrafficLights ? (
                <div className="titlebar-traffic-light-pad" aria-hidden />
              ) : null}
              <span className="min-w-0 flex-1 truncate text-foreground">{app.server}</span>
              <Button
                aria-label={exitLabel}
                title={exitLabel}
                size="icon-sm"
                variant="ghost"
                onClick={() => {
                  setDisplayMode('inline')
                  themeScope.current?.scrollIntoView({ block: 'nearest' })
                }}
              >
                <Minimize2 className="size-4" />
              </Button>
              {fullscreen && hasCustomTitleBar ? (
                <div className="window-controls-titlebar-spacer" aria-hidden />
              ) : null}
            </div>
          ) : null}
          {lifted && notice ? (
            <p className="shrink-0 px-3 py-1 text-xs text-muted-foreground">{notice}</p>
          ) : null}
          {children}
        </div>
      </div>
    </>
  )
}
