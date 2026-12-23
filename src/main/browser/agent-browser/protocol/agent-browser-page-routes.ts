import type { SessionState } from '../session-lifecycle/agent-browser-session-state'
import { applyInterceptPatterns as apply } from './agent-browser-intercept'

export async function syncPageRoutes(
  session: SessionState,
  enabled: Set<string>,
  next: Set<string> | undefined,
  run: (commands: string[][], rollback?: boolean) => Promise<unknown>,
  failure: (message: string) => Error
): Promise<void> {
  const active = session.activeInterceptPatterns
  const cleanup = async (): Promise<void> => {
    if (session.unconfirmedRoutes?.size) {
      await apply('unroute', session.unconfirmedRoutes, (batch) => run(batch, true), failure)
      session.unconfirmedRoutes = undefined
    }
  }
  await cleanup()
  // A mixed exec batch keeps this reference while replay precedes the actual command.
  const confirmed = next ? new Set<string>() : active
  const additions = new Set<string>()
  const remember = (pattern: string): void => {
    if (!enabled.has(pattern) && !session.rawRoutes?.has(pattern)) {
      additions.add(pattern)
    }
  }
  const confirm = (pattern: string): void => {
    confirmed.add(pattern)
    remember(pattern)
  }
  const forget = (pattern: string): void => {
    active.delete(pattern)
    session.rawRoutes?.delete(pattern)
  }
  try {
    const unknown = (batch: string[]): void => batch.forEach(remember)
    await apply('route', next ?? enabled, run, failure, confirm, active, unknown)
    if (next && enabled.size) {
      const lost = (batch: string[]): void => batch.forEach((pattern) => active.delete(pattern))
      await apply('unroute', enabled, run, failure, forget, next, lost)
    }
    if (session.activeInterceptPatterns !== active) {
      throw failure('The browser helper restarted while installing routes.')
    }
    session.activeInterceptPatterns = confirmed
  } catch (error) {
    if (additions.size) {
      session.unconfirmedRoutes = additions
      await cleanup().catch(() => {})
    }
    throw error
  }
}
