import { BrowserPageInitializationActionParams } from '#shared/browser/client-hosting/browser-page-initialization-action'
import { projectSessionTabsForClient } from '../session-tabs/session-tabs-client-projection'
import { defineMethod } from '../../core'

export const BROWSER_PAGE_INITIALIZATION_ACTION_METHODS = [
  defineMethod({
    name: 'browser.clientPage.initializationAction',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownClientPage' } },
    params: BrowserPageInitializationActionParams,
    handler: async (params, { runtime, pairedDeviceId, clientKind, clientCapabilities }) => {
      await runtime.parts.browser.browserRpcRouting.actOnPageInitialization(params)
      const snapshot = projectSessionTabsForClient(
        await runtime.parts.tabs.listMobileSessionTabs(params.worktree, pairedDeviceId, {
          includeInitialSurfaceLaunch: true
        }),
        clientKind,
        clientCapabilities,
        runtime.parts.browser
      )
      runtime.parts.tabs.observeClientHostedPageSnapshots([snapshot], pairedDeviceId)
      return snapshot
    }
  })
]
