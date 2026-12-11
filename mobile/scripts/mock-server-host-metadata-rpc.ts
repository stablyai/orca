import type { RpcRequest, RpcResponse } from './mock-server-rpc-handlers'

type Respond = (response: RpcResponse) => void
type Success = (id: string, result: unknown, streaming?: boolean) => RpcResponse

/** Discovery and capability RPCs that host-scoped mobile screens query on boot. */
export function handleMockHostMetadataRequest(
  request: RpcRequest,
  respond: Respond,
  success: Success
): boolean {
  switch (request.method) {
    case 'runtime.clientEvents.subscribe':
      respond(
        success(request.id, { type: 'ready', subscriptionId: `mock-sub-${request.id}` }, true)
      )
      return true

    case 'runtime.clientEvents.unsubscribe':
      respond(success(request.id, { unsubscribed: true }))
      return true

    case 'mobileRelay.projectSections':
      respond(success(request.id, { catalog: null }))
      return true

    case 'projectGroup.list':
      respond(success(request.id, { groups: [] }))
      return true

    case 'projectHostSetup.list':
      respond(success(request.id, { setups: [] }))
      return true

    case 'ssh.listTargetSummaries':
      respond(success(request.id, { targets: [] }))
      return true

    case 'ssh.getState':
    case 'ssh.connect':
      respond(
        success(request.id, {
          state: {
            targetId: String(request.params?.targetId ?? ''),
            status: 'connected',
            error: null,
            reconnectAttempt: 0
          }
        })
      )
      return true

    case 'hostedReview.detectProvider':
      respond(success(request.id, 'unsupported'))
      return true

    case 'hostedReview.getCreationEligibility':
      respond(
        success(request.id, {
          provider: 'unsupported',
          review: null,
          canCreate: false,
          blockedReason: null,
          nextAction: 'none',
          reviewLookupOutcome: 'none'
        })
      )
      return true

    case 'speech.models.list':
      respond(success(request.id, { enabled: false, models: [] }))
      return true

    case 'worktree.prefetchCreateBase':
      respond(success(request.id, { ok: true }))
      return true

    case 'worktree.listRetiredNames':
      respond(success(request.id, { names: [] }))
      return true

    case 'repo.baseRefDefault':
      respond(success(request.id, { defaultBaseRef: 'origin/main' }))
      return true

    case 'host.platform':
      respond(success(request.id, { platform: 'darwin' }))
      return true

    default:
      return false
  }
}
