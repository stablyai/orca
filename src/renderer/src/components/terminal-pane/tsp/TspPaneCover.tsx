// Covers a terminal pane with the native surface its program (omp) drew over TSP; xterm keeps keyboard focus underneath.
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { cn } from '@/lib/class-names'
import { setWebglChatCoverOccluded } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-hidden-canvas-release'
import { restoreWebglAfterChatCover } from '@/lib/pane-manager/terminal-rendering/pane-webgl-reattach'
import {
  normalizeSyntaxColorScheme,
  SyntaxColorSchemeContext
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import { NATIVE_CHAT_APPEARANCE_ROOT_CLASS } from '@/components/native-chat/appearance/native-chat-appearance-style'
import { useNativeChatStoreAppearanceStyle } from '@/components/native-chat/appearance/use-native-chat-store-appearance-style'
import type { TspHostSession } from '../../../../../shared/tsp/tsp-host-session'
import type { TspSurfaceSnapshot } from '../../../../../shared/tsp/tsp-document-contract'
import type { TerminalPaneController } from '../controller/use-terminal-pane-controller'
import { readTspCoverSurface, useTspPaneSession } from './tsp-pane-host-registry'
import { useTspCoverFocusPolicy } from './tsp-cover-focus-policy'
import { TspSurfaceView } from './TspSurfaceView'
import { resolveTerminalHttpLinkSourceOwner } from '../links/http/terminal-http-link-source-owner'
import { openTspPaneLink, type TspOpenLink } from './tsp-pane-link-open'

const IS_MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

type CoverPane = Pick<ManagedPane, 'container' | 'terminal'>

/** Top surface while the program has a live one; undefined hides the cover and shows xterm's rows. */
function useTspCoverSurface(session: TspHostSession): TspSurfaceSnapshot | undefined {
  const subscribe = useCallback(
    (listener: () => void) => session.subscribeSurfaces(listener),
    [session]
  )
  return useSyncExternalStore(subscribe, () => readTspCoverSurface(session))
}

export function TspPaneCover({
  pane,
  session,
  surface,
  openLink
}: {
  pane: CoverPane
  session: TspHostSession
  surface: TspSurfaceSnapshot
  openLink: TspOpenLink
}): React.JSX.Element {
  const coverRef = useRef<HTMLDivElement>(null)
  const appearance = useNativeChatStoreAppearanceStyle()
  const syntaxColorScheme = normalizeSyntaxColorScheme(appearance.colorScheme)
  useTspCoverFocusPolicy(coverRef, pane.terminal, IS_MAC)
  // Collapse the occluded WebGL backing while covered; restore synchronously when xterm shows again.
  useLayoutEffect(() => {
    setWebglChatCoverOccluded(pane.terminal, true)
    return () => {
      setWebglChatCoverOccluded(pane.terminal, false)
      restoreWebglAfterChatCover(pane.terminal)
    }
  }, [pane.terminal])
  return (
    <div
      ref={coverRef}
      data-tsp-cover=""
      className={cn(
        NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
        appearance.colorScheme === 'dark'
          ? 'nc-d'
          : appearance.colorScheme === 'light'
            ? 'nc-l'
            : undefined,
        // tsp-pane-cover: terminal.css insets it below the pane header when one is shown.
        'tsp-pane-cover absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col [container-type:size]'
      )}
      style={appearance}
      data-native-chat-scheme={appearance.colorScheme}
    >
      <SyntaxColorSchemeContext.Provider value={syntaxColorScheme}>
        <TspSurfaceView session={session} surface={surface} openLink={openLink} />
      </SyntaxColorSchemeContext.Provider>
    </div>
  )
}

function TspPaneCoverPortal({
  pane,
  session,
  openLink
}: {
  pane: ManagedPane
  session: TspHostSession
  openLink: TspOpenLink
}): React.JSX.Element | null {
  const surface = useTspCoverSurface(session)
  if (!surface) {
    return null
  }
  return createPortal(
    <TspPaneCover pane={pane} session={session} surface={surface} openLink={openLink} />,
    pane.container,
    `tsp-cover-${pane.id}`
  )
}

function TspPaneSessionPortal({
  pane,
  controller
}: {
  pane: ManagedPane
  controller: TerminalPaneController
}): React.JSX.Element | null {
  const session = useTspPaneSession(pane.terminal)
  const { worktreeId, tabId, paneTransportsRef, requestOpenLinksInAppPreference } = controller
  // Same workspace and PTY owner the pane's OSC 8 links route with, so a remote pane's links stay on its host.
  const openLink = useCallback<TspOpenLink>(
    (url, event) =>
      openTspPaneLink(url, event, {
        worktreeId,
        tabId,
        sourceOwner: resolveTerminalHttpLinkSourceOwner(paneTransportsRef.current.get(pane.id)),
        requestOpenLinksInAppPreference
      }),
    [worktreeId, tabId, paneTransportsRef, requestOpenLinksInAppPreference, pane.id]
  )
  return session ? (
    <TspPaneCoverPortal key={pane.id} pane={pane} session={session} openLink={openLink} />
  ) : null
}

/** One cover per pane whose program opened a TSP surface; native chat panes keep their own cover. */
export function TerminalPaneTspPortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element {
  const { managedPanes, chatPane, effectiveChatViewMode } = controller
  const chatPaneId = effectiveChatViewMode ? chatPane?.id : undefined
  return (
    <>
      {managedPanes.map((pane) =>
        pane.id === chatPaneId ? null : (
          <TspPaneSessionPortal key={pane.id} pane={pane} controller={controller} />
        )
      )}
    </>
  )
}
