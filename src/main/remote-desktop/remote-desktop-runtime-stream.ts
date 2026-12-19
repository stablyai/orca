import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import type {
  RemoteDesktopRuntimeEvent,
  RemoteDesktopRuntimeStream
} from './remote-desktop-runtime-connection'

const SUBSCRIBE_TIMEOUT_MS = 15_000

/** Opens a paired host's `remoteDesktop.stream` and turns transport frames into stream events. */
export async function openRemoteDesktopRuntimeStream(
  environmentId: string,
  onEvent: (event: RemoteDesktopRuntimeEvent) => void
): Promise<RemoteDesktopRuntimeStream> {
  const userDataPath = getAppEnvironment().getPath('userData')
  const subscription = await subscribeRuntimeEnvironment(
    userDataPath,
    environmentId,
    'remoteDesktop.stream',
    {},
    SUBSCRIBE_TIMEOUT_MS,
    {
      onEvent: (payload) => {
        if (payload.type === 'response') {
          const { response } = payload
          if (response.ok) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session service reads only known `type`s and ignores the rest.
            onEvent(response.result as RemoteDesktopRuntimeEvent)
          } else {
            onEvent({ type: 'error', message: response.error.message, code: response.error.code })
          }
        } else if (payload.type === 'error') {
          onEvent({ type: 'error', message: payload.message, code: payload.code })
        } else if (payload.type === 'close') {
          onEvent({ type: 'end' })
        }
      },
      onClose: () => onEvent({ type: 'end' })
    }
  )
  return {
    write: async (subscriptionId, data) => {
      await callRuntimeEnvironment(userDataPath, environmentId, 'remoteDesktop.write', {
        subscriptionId,
        data
      })
    },
    close: () => subscription.close()
  }
}
