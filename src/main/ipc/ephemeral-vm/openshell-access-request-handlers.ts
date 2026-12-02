import { app } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  decideOpenShellAccessRequest,
  listOpenShellAccessRequests,
  type OpenShellAccessDecision
} from '../../environment-providers/openshell/openshell-access-request-commands'

export const OPENSHELL_ACCESS_REQUEST_CHANNELS = [
  'ephemeralVm:listOpenShellAccessRequests',
  'ephemeralVm:decideOpenShellAccessRequest'
] as const

export function registerOpenShellAccessRequestHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('ephemeralVm:listOpenShellAccessRequests', () =>
    listOpenShellAccessRequests(app.getPath('userData'))
  )
  ipc.handle('ephemeralVm:decideOpenShellAccessRequest', (_event, args: OpenShellAccessDecision) =>
    decideOpenShellAccessRequest(app.getPath('userData'), {
      runtimeId: String(args?.runtimeId ?? ''),
      chunkId: String(args?.chunkId ?? ''),
      decision: args?.decision === 'approve' ? 'approve' : 'reject',
      ...(typeof args?.reason === 'string' ? { reason: args.reason } : {})
    })
  )
}
