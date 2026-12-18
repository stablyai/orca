import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { hasLocalDesktopFocus } from './plugin-desktop-focus'

/** `orca plugin open` / `shot`: main asks this window to show a plugin view and answers it. */
export function registerPluginViewIpcBridge(unsubs: (() => void)[]): void {
  const plugins = window.api?.plugins
  if (!plugins?.onViewRequest || !plugins.answerViewRequest) {
    return
  }
  const answer = plugins.answerViewRequest
  let focusId: string | undefined
  unsubs.push(
    subscribeAppStoreKeys(['activeWorkspaceExecutionHostId', 'settings'], () => {
      if (focusId && !hasLocalDesktopFocus(useAppStore.getState())) {
        focusId = undefined
      }
    }),
    plugins.onViewRequest((request) => {
      if (request.kind === 'desktop-context') {
        if (hasLocalDesktopFocus(useAppStore.getState())) {
          focusId ??= createNonSecureContextUuid()
          answer({
            requestId: request.requestId,
            ok: true,
            desktop: { focusId, locale: getIntlLocale() }
          })
        } else {
          answer({
            requestId: request.requestId,
            ok: false,
            code: 'not_local',
            message: translate(
              'plugins.desktop.local',
              'Desktop commands require a local Mac workspace'
            )
          })
        }
        return
      }
      // Lazy: the handler pulls in plugin stores most sessions never need.
      void import('@/components/plugins/view/plugin-view-request-handler')
        .then(({ handlePluginViewRequest }) => handlePluginViewRequest(request))
        .then(answer, (error: unknown) =>
          answer({
            requestId: request.requestId,
            ok: false,
            code: 'renderer_error',
            message: error instanceof Error ? error.message : String(error)
          })
        )
    })
  )
}
