import { useMemo, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import {
  normalizeSyntaxColorScheme,
  SyntaxColorSchemeContext
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import { NATIVE_CHAT_APPEARANCE_ROOT_CLASS } from './appearance/native-chat-appearance-style'
import { NativeChatFindBar } from './viewport/find/NativeChatFindBar'
import {
  NativeChatCancelFindLanding,
  NativeChatFindFoldContext,
  NativeChatFindQueryContext,
  nativeChatFindQuery
} from './viewport/find/native-chat-find-query'
import { NativeChatSessionHistoryScopeContext } from './native-chat-session-history-scope'
import { NativeChatLinkProviders } from './links/actions/NativeChatLinkProviders'
import type { NativeChatHostFind } from './viewport/find/native-chat-host-find'
import type { NativeChatSurfaceState } from './use-native-chat-surface'
import { NativeChatVideoNotesHost } from './media/notes/video/NativeChatVideoNotesHost'

/** Every chat screen's root: the surface's handlers, appearance, context menu, link popover, and
 *  the link handler its rows read, and the Session History its composer's `/resume` opens. */
export function NativeChatSurface({
  surface,
  findFoldMode = 'turkish-i',
  working,
  children,
  className,
  ...dataAttributes
}: {
  surface: NativeChatSurfaceState
  findFoldMode?: NativeChatHostFind['foldSearchVariants']
  working: boolean
  children: ReactNode
  /** Extra root classes, e.g. `relative` for panes with a sliding sheet layer. */
  className?: string
} & Record<`data-${string}`, string | undefined>): React.JSX.Element {
  const {
    rootRef,
    rootProps,
    appearance,
    onLinkClick,
    openFile,
    sessionHistory,
    find,
    menu,
    linkActionRequest,
    closeLinkActions
  } = surface
  const cancelFindLanding = useRef<(() => void) | null>(null)
  const findLanding = useMemo(
    () => ({
      cancel: () => cancelFindLanding.current?.(),
      register: (cancel: () => void) => {
        cancelFindLanding.current = cancel
        return () => {
          if (cancelFindLanding.current === cancel) {
            cancelFindLanding.current = null
          }
        }
      }
    }),
    []
  )
  const syntaxColorScheme = normalizeSyntaxColorScheme(appearance.colorScheme)
  return (
    <div
      ref={rootRef}
      data-native-chat-root="true"
      data-native-chat-working={working ? 'true' : 'false'}
      tabIndex={-1}
      {...dataAttributes}
      {...rootProps}
      className={cn(
        NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
        appearance.colorScheme === 'dark'
          ? 'nc-d'
          : appearance.colorScheme === 'light'
            ? 'nc-l'
            : undefined,
        // Static: focus:outline-none toggles a variable on this ::selection owner, restyling the whole transcript.
        // Size containment lets descendants size against the chat pane (`cqh`) rather than the window.
        'flex h-full min-h-0 w-full flex-col outline-none [container-type:size]',
        className
      )}
      style={appearance}
      data-native-chat-scheme={appearance.colorScheme}
    >
      <SyntaxColorSchemeContext.Provider value={syntaxColorScheme}>
        <NativeChatLinkProviders links={{ onLinkClick, openFile }}>
          <NativeChatSessionHistoryScopeContext.Provider value={sessionHistory}>
            <NativeChatFindQueryContext value={find.isOpen ? nativeChatFindQuery(find.query) : ''}>
              <NativeChatFindFoldContext value={findFoldMode}>
                <NativeChatCancelFindLanding value={findLanding}>
                  {children}
                </NativeChatCancelFindLanding>
              </NativeChatFindFoldContext>
            </NativeChatFindQueryContext>
          </NativeChatSessionHistoryScopeContext.Provider>
        </NativeChatLinkProviders>
      </SyntaxColorSchemeContext.Provider>

      {menu}
      <LinkActionPopover request={linkActionRequest} onClose={closeLinkActions} />
      <NativeChatVideoNotesHost root={rootRef} />
    </div>
  )
}

/** The surface's Find bar, placed by each screen over its transcript. */
export function NativeChatSurfaceFindBar({
  surface,
  isVisible
}: {
  surface: NativeChatSurfaceState
  isVisible: boolean
}): React.JSX.Element | null {
  return surface.find.isOpen ? (
    <NativeChatFindBar key={surface.findKey} find={surface.find} isVisible={isVisible} />
  ) : null
}
