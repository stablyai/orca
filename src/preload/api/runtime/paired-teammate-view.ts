import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'

type Binding = { view: string; environmentId: string }
type View = { args: Binding; selector: string; pending?: Promise<void>; bound?: boolean }

// One active view per document. A stream can retry before the window hears that the core is back.
export function pairedTeammateView(bind: (args: Binding) => Promise<void>) {
  let current: View | undefined
  const waiting = new Map<string, symbol>()

  function ensureBound(view: View): Promise<void> {
    return (view.pending ??= bind(view.args).then(
      () => {
        if (current !== view) {
          throw new Error('Teammate view disconnected.')
        }
        view.bound = true
      },
      (error: unknown) => {
        view.pending = undefined
        throw error
      }
    ))
  }

  return {
    open(args: Binding): Promise<void> {
      if (!isPersonWorkspaceKey(args.view)) {
        return bind(args)
      }
      current = {
        args: { view: args.view, environmentId: args.environmentId },
        selector: teammateViewOwner(args.view)
      }
      return ensureBound(current)
    },
    disconnected(): void {
      if (current) {
        current = { args: current.args, selector: current.selector }
      }
    },
    restore(active: string | null): void {
      if (current && current.args.view === active) {
        void ensureBound(current).catch(() => {})
      }
    },
    cancel(id: string): boolean {
      return waiting.delete(id)
    },
    pending(selector: string) {
      const view = current
      if (!view || view.selector !== selector || view.bound) {
        return null
      }
      return async <T>(send: () => Promise<T>, subscriptionId?: string): Promise<T> => {
        const token = Symbol()
        if (subscriptionId) {
          if (waiting.has(subscriptionId)) {
            throw new Error('Runtime environment subscription id already exists')
          }
          waiting.set(subscriptionId, token)
        }
        try {
          await ensureBound(view)
          if (current !== view || (subscriptionId && waiting.get(subscriptionId) !== token)) {
            throw new Error('Teammate view disconnected.')
          }
          return send()
        } finally {
          if (subscriptionId && waiting.get(subscriptionId) === token) {
            waiting.delete(subscriptionId)
          }
        }
      }
    }
  }
}
