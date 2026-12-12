import { ipcMain } from 'electron'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  RouteCommandSchema,
  runRouteCommand,
  type RouteReply
} from '../../../../shared/remote-runtime/routes/route-commands'
import { RouteError } from '../../../../shared/remote-runtime/routes/route-preferences'
import { desktopRoutes } from '../connections/runtime-environment-direct-routes'
import { withRuntimeEnvironmentStatusOwner } from '../connections/runtime-environment-request-connections'
import { getRuntimeEnvironmentStatus } from '../status/runtime-environment-status-probe'
import { isHostWindowDocument } from '../teammate-view/teammate-view-channel'
import {
  clearRuntimeEnvironmentManualDisconnect,
  isRuntimeEnvironmentManuallyDisconnected
} from './runtime-environment-manual-disconnect'
import { noteRuntimeEnvironmentConnectRequested } from '../pairing/runtime-environment-pairing-refusal-registry'

export function registerRuntimeEnvironmentRouteHandlers(getUserDataPath: () => string): void {
  ipcMain.handle(
    'runtimeEnvironments:routes',
    async (event, id: unknown, input: unknown): Promise<RouteReply> => {
      if (!isHostWindowDocument(event) || typeof id !== 'string' || !id) {
        return { ok: false, problem: 'unsupported' }
      }
      const command = RouteCommandSchema.safeParse(input).data
      if (!command) {
        return { ok: false, problem: 'invalid' }
      }
      try {
        const root = getUserDataPath()
        const environment = await resolveEnvironment(root, id)
        const owner = environment.id === id ? desktopRoutes(root, environment) : null
        if (!owner) {
          return { ok: false, problem: 'unsupported' }
        }
        let routes = await owner.controller()
        if (command.kind === 'connectVia') {
          if (
            !routes.prefs.routes.some((r) => r.id === command.id) ||
            (routes.prefs.pinnedId && routes.prefs.pinnedId !== command.id)
          ) {
            return { ok: false, problem: 'conflict' }
          }
          const held = isRuntimeEnvironmentManuallyDisconnected(id)
          if (held) {
            clearRuntimeEnvironmentManualDisconnect(id)
          }
          noteRuntimeEnvironmentConnectRequested(id)
          if (held) {
            // Reconnect retires the disconnected owner. Apply the one-time selection to its successor.
            const fresh = await withRuntimeEnvironmentStatusOwner(root, id, (current) =>
              desktopRoutes(root, current)
            )
            if (!fresh || fresh.binding !== owner.binding) {
              return { ok: false, problem: 'conflict' }
            }
            routes = await fresh.controller()
          }
        }
        const reply = await runRouteCommand(routes, command)
        if (reply.ok && command.kind === 'connectVia') {
          void getRuntimeEnvironmentStatus(root, id, undefined, { reconnect: true }).catch(() => {})
        }
        return reply
      } catch (error) {
        return { ok: false, problem: error instanceof RouteError ? error.problem : 'unreachable' }
      }
    }
  )
}
