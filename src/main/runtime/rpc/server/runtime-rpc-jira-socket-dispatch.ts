import {
  JIRA_CONNECT,
  JIRA_MOBILE_SETUP,
  JIRA_RELAY_REQUEST_PREFIX,
  isJiraMobileSetup
} from '../../../../shared/work-items/jira-mobile-setup'
import { ExpectedRuntimeSourceSchema } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import { runtimeSourceFence } from '../dispatch/runtime-source-admission'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { RpcRequest } from '../core'
import { jiraDestinationChanged } from './jira-setup-owner'
import type { DeviceEntry } from './pairing/device-entry'
import type { RuntimeRpcJiraMobileSetup } from './runtime-rpc-jira-mobile-setup'

import type { RelayedPhone } from '../../mobile-desktop-relay/mobile-desktop-relay-link'

type Reply = (frame: string) => void

export class RuntimeRpcJiraSocketDispatch {
  private readonly active = new WeakMap<AuthenticatedMobileSocket, Set<string>>()

  constructor(
    private readonly setup: RuntimeRpcJiraMobileSetup,
    private readonly resolve: (socket: AuthenticatedMobileSocket) => DeviceEntry | null,
    private readonly relay: () => MobileDesktopRelay | null
  ) {}

  hasRequest(socket: AuthenticatedMobileSocket, id: string): boolean {
    return this.active.get(socket)?.has(id) ?? false
  }

  handle(
    request: RpcRequest,
    scope: DeviceEntry['scope'],
    socket: AuthenticatedMobileSocket | undefined,
    reply: Reply,
    sendBinary: RelayedPhone['sendBinary'],
    dispatchLocal: (beforeHandler: () => void, reply: Reply) => Promise<void>
  ): boolean | Promise<void> {
    if (socket && this.hasRequest(socket, request.id)) {
      return true
    }
    if (
      request.id.startsWith(JIRA_RELAY_REQUEST_PREFIX) &&
      !(scope === 'mobile' && socket && this.resolve(socket)?.parentDeviceId)
    ) {
      reply(JSON.stringify(this.setup.failure(request, undefined)))
      return true
    }
    if (scope !== 'mobile' || !isJiraMobileSetup(request.method)) {
      return false
    }
    if (!socket) {
      reply(JSON.stringify(this.setup.failure(request, undefined)))
      return true
    }
    return this.dispatch(request, socket, reply, sendBinary, dispatchLocal)
  }

  private async dispatch(
    request: RpcRequest,
    socket: AuthenticatedMobileSocket,
    reply: Reply,
    sendBinary: RelayedPhone['sendBinary'],
    dispatchLocal: (beforeHandler: () => void, reply: Reply) => Promise<void>
  ): Promise<void> {
    const parent = this.resolve(socket)?.parentDeviceId
    const current = () => {
      const device = this.resolve(socket)
      return device?.scope === 'mobile' && device.parentDeviceId === parent
    }
    const requests = this.active.get(socket) ?? new Set<string>()
    this.active.set(socket, requests)
    requests.add(request.id)
    const hop = {
      phone: {
        connectionId: socket.connectionId,
        deviceId: socket.device.deviceId,
        deviceToken: socket.device.clientId,
        clientCapabilities: () => socket.clientCapabilities,
        isProtectedReplyId: (id: string) => requests.has(id),
        reply,
        sendBinary
      },
      current,
      relay: this.relay()
    }
    try {
      let admit: () => boolean
      if (parent) {
        admit = () =>
          current() &&
          request.method === JIRA_CONNECT &&
          request.executionHost === undefined &&
          request.jiraSetupLease === undefined &&
          ExpectedRuntimeSourceSchema.safeParse(request.expectedRuntimeSource).success &&
          !runtimeSourceFence(request, { runtimeId: this.setup.runtimeId() })
        if (!admit()) {
          reply(JSON.stringify(this.setup.executorRefusal(request)))
          return
        }
      } else if (request.method === JIRA_MOBILE_SETUP) {
        const answer = await this.setup.setup(request, hop)
        if (current()) {
          reply(JSON.stringify(answer))
        }
        return
      } else {
        let commit: ReturnType<RuntimeRpcJiraMobileSetup['commit']>
        try {
          commit = this.setup.commit(request, hop)
        } catch (error) {
          reply(JSON.stringify(this.setup.failure(request, error)))
          return
        }
        if (!commit) {
          reply(JSON.stringify(this.setup.finish(request, 'unknown')))
          return
        }
        if (commit.relay) {
          const result = await (hop.relay?.commitJiraTarget(commit.relay, request, commit.admit) ??
            'refused')
          if (current()) {
            reply(JSON.stringify(this.setup.finish(request, result)))
          }
          return
        }
        admit = commit.admit
      }
      let invoked = false
      await dispatchLocal(
        () => {
          if (!admit()) {
            throw jiraDestinationChanged()
          }
          // A later selector change does not retarget this handler's asynchronous write.
          invoked = true
        },
        (frame) => {
          if (current()) {
            const answer = this.setup.finishLocal(request, frame, invoked)
            // Only the first hop mints delivery evidence for the phone.
            reply(
              JSON.stringify(parent && !answer.ok ? this.setup.executorRefusal(request) : answer)
            )
          }
        }
      )
    } finally {
      requests.delete(request.id)
    }
  }
}
