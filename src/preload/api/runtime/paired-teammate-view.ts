import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'

type Binding = { view: string; environmentId: string }
type View = { args: Binding; selector: string; pending?: Promise<void>; bound?: boolean }

// A stream can retry before the window hears that the core is back.
export function pairedTeammateView(bind: (args: Binding) => Promise<void>) {
  const views = new Map<string, View>()
  const waiting = new Map<string, symbol>()

  function ensureBound(view: View): Promise<void> {
    return (view.pending ??= bind(view.args).then(
      () => {
        if (views.get(view.selector) !== view) {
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
      const selector = teammateViewOwner(args.view)
      const opening = views.get(selector)
      if (
        opening?.pending &&
        !opening.bound &&
        opening.args.environmentId === args.environmentId &&
        opening.args.view === args.view
      ) {
        return opening.pending
      }
      const view = {
        args: { view: args.view, environmentId: args.environmentId },
        selector
      }
      views.set(selector, view)
      return ensureBound(view)
    },
    disconnected(): void {
      for (const [selector, view] of views) {
        views.set(selector, { args: view.args, selector })
      }
    },
    release(view: string): void {
      if (isPersonWorkspaceKey(view)) {
        views.delete(teammateViewOwner(view))
      }
    },
    restore(): void {
      for (const view of views.values()) {
        void ensureBound(view).catch(() => {})
      }
    },
    cancel(id: string): boolean {
      return waiting.delete(id)
    },
    pending(selector: string) {
      const view = views.get(selector)
      if (!view || view.bound) {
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
          if (
            views.get(view.selector) !== view ||
            (subscriptionId && waiting.get(subscriptionId) !== token)
          ) {
            throw new Error('Teammate view disconnected.')
          }
        } finally {
          if (subscriptionId && waiting.get(subscriptionId) === token) {
            waiting.delete(subscriptionId)
          }
        }
        return send()
      }
    }
  }
}
