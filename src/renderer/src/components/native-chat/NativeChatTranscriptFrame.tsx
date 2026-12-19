import { NativeChatPaneFileDropScope } from './attachments/intake/NativeChatPaneFileDropSurface'
import * as childNavigation from './native-chat-child-navigation'
import { NativeChatSurface } from './NativeChatSurface'
import { NativeChatAntigravityAuthProvider } from './antigravity-auth/native-chat-antigravity-auth'
import { NativeChatSlackMirrorContext } from './slack-mirror/native-chat-slack-mirror'
export function NativeChatTranscriptFrame({
  auth,
  slackMirror,
  childNavigator,
  overlay,
  surface,
  working,
  children
}: React.PropsWithChildren<{
  auth: React.ComponentProps<typeof NativeChatAntigravityAuthProvider>['target']
  slackMirror: React.ContextType<typeof NativeChatSlackMirrorContext>
  childNavigator: ReturnType<typeof childNavigation.useNativeChatChildNavigator>
  overlay: React.ReactNode
  surface: React.ComponentProps<typeof NativeChatSurface>['surface']
  working: boolean
}>): React.JSX.Element {
  return (
    <NativeChatAntigravityAuthProvider target={auth}>
      <NativeChatSlackMirrorContext.Provider value={slackMirror}>
        <childNavigation.NativeChatChildNavigationContext.Provider
          value={childNavigator.navigation}
        >
          <NativeChatSurface
            surface={surface}
            working={working}
            className="relative [container-type:size]"
          >
            <NativeChatPaneFileDropScope
              enabled={childNavigator.child === null}
              hidden={childNavigator.child !== null}
              inert={childNavigator.child !== null}
              className={childNavigator.child ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}
            >
              {children}
            </NativeChatPaneFileDropScope>
            {overlay}
          </NativeChatSurface>
        </childNavigation.NativeChatChildNavigationContext.Provider>
      </NativeChatSlackMirrorContext.Provider>
    </NativeChatAntigravityAuthProvider>
  )
}
