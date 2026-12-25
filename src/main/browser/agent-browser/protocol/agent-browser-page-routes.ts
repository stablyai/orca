import type { SessionState } from '../session-lifecycle/agent-browser-session-state'
import { applyInterceptPatterns as apply } from './agent-browser-intercept'

export async function syncPageRoutes(
  session: SessionState,
  enabled: Set<string>,
  next: Set<string> | undefined,
  run: (commands: string[][], rollback?: boolean) => Promise<unknown>,
  failure: (message: string) => Error
): Promise<void> {
  const { activeInterceptPatterns: active, rawRoutes: raw } = session
  const recover = (batch: string[][]): Promise<unknown> => run(batch, true)
  const keepRaw = (p: string): boolean => raw?.confirmed(p) === true
  const cleanup = async (): Promise<void> => {
    if (session.unconfirmedRoutes?.size) {
      await apply('unroute', session.unconfirmedRoutes, recover, failure, undefined, keepRaw)
      session.unconfirmedRoutes = undefined
    }
  }
  await cleanup()
  // A mixed exec batch keeps this reference while replay precedes the actual command.
  const confirmed = next ? new Set<string>() : active
  const additions = new Set<string>()
  const remember = (pattern: string): void => {
    if (!enabled.has(pattern) && !raw?.has(pattern)) {
      additions.add(pattern)
    }
  }
  const confirm = (pattern: string): void => {
    confirmed.add(pattern)
    remember(pattern)
  }
  const isActive = active.has.bind(active)
  try {
    const unknown = (batch: string[]): void => batch.forEach(remember)
    await apply('route', next ?? enabled, run, failure, confirm, isActive, unknown)
    if (next && enabled.size) {
      // Unroute removes every registration of this glob, including the user's raw rules.
      const keep = (p: string) => next.has(p) || keepRaw(p)
      const forget = active.delete.bind(active)
      const lost = (batch: string[]): void => batch.forEach(forget)
      await apply('unroute', enabled, run, failure, forget, keep, lost)
    }
    if (session.activeInterceptPatterns !== active) {
      throw failure('The browser helper restarted while installing routes.')
    }
    session.activeInterceptPatterns = confirmed
  } catch (error) {
    if (next && active.size < enabled.size && session.activeInterceptPatterns === active) {
      const add = active.add.bind(active)
      await apply('route', enabled, recover, failure, add, isActive).catch(() => {})
    }
    if (additions.size) {
      session.unconfirmedRoutes = additions
      await cleanup().catch(() => {})
    }
    throw error
  }
}
