import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import {
  BrowserClientHostPlacementPreparationRequest,
  type BrowserClientHostViewer,
  type BrowserPageCreationPlacement
} from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import { pairedRuntimeBrowserClientHostViewer } from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-viewers'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { prepareRuntimeEnvironmentBrowserPlacement } from '../../../runtime/environments/browser-hosting/runtime-environment-browser-placement'
import { isTeammateViewSelector } from '../../../bots/team-share/teammate-view-caller'
import { isHostWindowDocument } from '../../../runtime/environments/teammate-view/teammate-view-channel'
import { toBrowserClientHostPrepareIpcError } from '../../../../shared/browser/client-hosting/browser-client-host-prepare-error-code'
import { prepareTeammateViewBrowserPlacement } from '../../../runtime/environments/teammate-view/teammate-view-browser-host'

export function registerRuntimeEnvironmentBrowserClientHostHandler(
  options: {
    getUserDataPath: () => string
    getSettings: () => Pick<GlobalSettings, 'browserClientHostedRemoteEnabled'>
  },
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'runtimeEnvironments:prepareBrowserClientHostPlacement',
    async (event, input: unknown): Promise<BrowserPageCreationPlacement> => {
      try {
        const args = BrowserClientHostPlacementPreparationRequest.parse(input)
        const enabled = options.getSettings().browserClientHostedRemoteEnabled !== false
        // A view answers its own placement, as it answers its calls and streams.
        return await (isTeammateViewSelector(args.selector)
          ? prepareTeammateViewBrowserPlacement({ ...args, enabled }, isHostWindowDocument(event))
          : prepareRuntimeEnvironmentBrowserPlacement(options.getUserDataPath(), {
              ...args,
              enabled
            }))
      } catch (error) {
        throw toBrowserClientHostPrepareIpcError(error)
      }
    }
  )
  ipc.handle(
    'runtimeEnvironments:browserClientHostViewer',
    (_event, environmentId: unknown): BrowserClientHostViewer | null =>
      typeof environmentId === 'string' ? pairedRuntimeBrowserClientHostViewer(environmentId) : null
  )
}
