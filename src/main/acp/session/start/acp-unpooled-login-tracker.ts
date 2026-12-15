import {
  matchesSharedServerRetireIdentity,
  type AcpSharedServerRetireScope
} from '../../launch/acp-launch-contract'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import type { AcpStructuredChild } from '../children/acp-structured-child'
import type { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'

export type AcpUnpooledLoginChildren = { sessions: { size: number } }

type TrackedUnpooledLogin = {
  connection: AcpStructuredConnection
  accountKey: string | undefined
  hasDirectLogin: boolean
  retired: boolean
  authRetired: boolean
}

const trackersByChildren = new WeakMap<AcpUnpooledLoginChildren, AcpUnpooledLoginTracker>()
const disposedChildren = new WeakSet<AcpUnpooledLoginChildren>()

export class AcpUnpooledLoginTracker {
  private readonly tracked = new Map<string, TrackedUnpooledLogin>()
  private readonly unsubscribe: () => void

  constructor(
    private readonly children: Pick<AcpStructuredChildren, 'sessions'>,
    subscribe: (listener: (scope: AcpSharedServerRetireScope) => void) => () => void
  ) {
    this.unsubscribe = subscribe((scope) => {
      if (typeof scope === 'object' && 'preserveLive' in scope && scope.preserveLive === true) {
        return
      }
      const auth = scope === 'auth'
      for (const [sessionId, entry] of this.tracked) {
        if (!matchesSharedServerRetireIdentity(entry.accountKey, entry.hasDirectLogin, scope)) {
          continue
        }
        entry.retired = true
        entry.authRetired ||= auth
        const live = this.children.sessions.get(sessionId)
        if (live?.connection === entry.connection) {
          live.loginInvalidated = true
          if (auth) {
            live.authRetired = true
          }
        }
      }
    })
  }

  track(
    sessionId: string,
    connection: AcpStructuredConnection,
    accountKey: string | undefined,
    hasDirectLogin: boolean,
    retired = false
  ): void {
    const entry: TrackedUnpooledLogin = {
      connection,
      accountKey,
      hasDirectLogin,
      retired,
      authRetired: false
    }
    this.tracked.set(sessionId, entry)
    connection.onExit(() => {
      if (this.tracked.get(sessionId) === entry) {
        this.tracked.delete(sessionId)
      }
    })
  }

  applyPublished(sessionId: string, session: AcpStructuredChild): void {
    const entry = this.tracked.get(sessionId)
    if (entry?.connection !== session.connection) {
      return
    }
    if (entry.retired) {
      session.loginInvalidated = true
    }
    if (entry.authRetired) {
      session.authRetired = true
    }
  }

  dispose(): void {
    this.unsubscribe()
    this.tracked.clear()
  }
}

export function ensureAcpUnpooledLoginTracker(
  children: Pick<AcpStructuredChildren, 'sessions'>,
  subscribe?: (listener: (scope: AcpSharedServerRetireScope) => void) => () => void
): AcpUnpooledLoginTracker | undefined {
  if (!subscribe || disposedChildren.has(children)) {
    return undefined
  }
  let tracker = trackersByChildren.get(children)
  if (!tracker) {
    tracker = new AcpUnpooledLoginTracker(children, subscribe)
    trackersByChildren.set(children, tracker)
  }
  return tracker
}

export function disposeAcpUnpooledLoginTracker(children: AcpUnpooledLoginChildren): void {
  disposedChildren.add(children)
  const tracker = trackersByChildren.get(children)
  if (tracker) {
    trackersByChildren.delete(children)
    tracker.dispose()
  }
}
