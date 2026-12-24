// Shared live worker-approval streams by coordinator chat, keyed per mounted publisher so unmounting
// one list never drops a surviving sibling's stream snapshot.
import type { WorkerApprovalAnswerDecision } from '../../../../src/shared/orchestration/approvals/worker-approval-payload'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileWorkerApproval } from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'

export type CoordinatorApprovals = {
  open: readonly MobileWorkerApproval[]
  /** What went wrong; null once the host took it. */
  answer: (
    entry: MobileWorkerApproval,
    decision: WorkerApprovalAnswerDecision
  ) => Promise<string | null>
}

const NO_APPROVALS: readonly MobileWorkerApproval[] = []
const publishersBySession = new Map<string, Map<symbol, CoordinatorApprovals>>()
const streams = new Map<string, CoordinatorApprovals>()
const listeners = new Set<() => void>()
let version = 0

function notify(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

function sameOpen(
  left: readonly MobileWorkerApproval[],
  right: readonly MobileWorkerApproval[]
): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index])
}

export function publishWorkerApprovalStream(
  sessionId: string,
  publisher: symbol,
  approvals: CoordinatorApprovals
): void {
  let publishers = publishersBySession.get(sessionId)
  if (!publishers) {
    publishers = new Map()
    publishersBySession.set(sessionId, publishers)
  }
  const previous = streams.get(sessionId)
  // Refresh Map insertion order so unmount fallback picks the most recently published survivor.
  publishers.delete(publisher)
  publishers.set(publisher, approvals)
  if (previous && sameOpen(previous.open, approvals.open) && previous.answer === approvals.answer) {
    return
  }
  streams.set(sessionId, approvals)
  notify()
}

export function unpublishWorkerApprovalStream(sessionId: string, publisher: symbol): void {
  const publishers = publishersBySession.get(sessionId)
  if (!publishers || !publishers.delete(publisher)) {
    return
  }
  if (publishers.size === 0) {
    publishersBySession.delete(sessionId)
    streams.delete(sessionId)
  } else {
    let surviving: CoordinatorApprovals | undefined
    for (const value of publishers.values()) {
      surviving = value
    }
    if (surviving) {
      streams.set(sessionId, surviving)
    }
  }
  notify()
}

export function subscribeWorkerApprovalStreams(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getWorkerApprovalStream(sessionId: string): CoordinatorApprovals | undefined {
  return streams.get(sessionId)
}

export function getWorkerApprovalStreamsVersion(): number {
  return version
}

export function openWorkerApprovalsForDispatch(
  sessionId: string,
  dispatchId: string
): readonly MobileWorkerApproval[] {
  const approvals = streams.get(sessionId)
  if (!approvals) {
    return NO_APPROVALS
  }
  return approvals.open.filter(({ approval }) => approval.worker.dispatchId === dispatchId)
}

/** One list keeps a coordinator live while either a visible row or a held answer needs it. */
export function createWorkerApprovalScope(client: RpcClient | null) {
  let visible: ReadonlyMap<string, RpcClient | null> = new Map()
  let held: readonly string[] = []
  const clientByCoordinator = new Map<string, RpcClient | null>()
  let nextKey = 0
  let sessions: readonly { key: number; id: string; client: RpcClient | null }[] = []
  const subscribers = new Set<() => void>()
  function refresh() {
    const ids = new Set([...visible.keys(), ...held])
    const previousById = new Map(sessions.map((route) => [route.id, route]))
    const next = [...ids].map((id) => {
      const owner = clientByCoordinator.get(id) ?? client
      const previous = previousById.get(id)
      return previous?.client === owner ? previous : { key: nextKey++, id, client: owner }
    })
    if (
      sessions.length === next.length &&
      sessions.every((entry, index) => entry === next[index])
    ) {
      return
    }
    sessions = next
    subscribers.forEach((notify) => notify())
  }
  return {
    client,
    getSnapshot: () => sessions,
    setVisible(next: ReadonlyMap<string, RpcClient | null>) {
      visible = next
      for (const [id, owner] of visible) {
        clientByCoordinator.set(id, owner)
      }
      refresh()
    },
    setHeld(next: readonly string[]) {
      held = next
      refresh()
    },
    subscribe(listener: () => void) {
      subscribers.add(listener)
      return () => {
        subscribers.delete(listener)
      }
    }
  }
}

export type WorkerApprovalScope = ReturnType<typeof createWorkerApprovalScope>
