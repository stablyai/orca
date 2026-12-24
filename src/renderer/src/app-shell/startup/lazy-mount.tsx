import {
  lazy,
  Suspense,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode
} from 'react'
import type { loadLazyWithRetry } from './lazy-with-retry'

type LoadableComponent = Awaited<ReturnType<Parameters<typeof loadLazyWithRetry>[0]>>['default']
type MountProps<T extends LoadableComponent> = ComponentProps<T> & {
  fallback: ReactNode
  recoveryEnabled?: boolean
}
export type LazyMount<T extends LoadableComponent> = ComponentType<MountProps<T>> & {
  getPending: () => Promise<unknown> | null
}

/** All mounted rows share one retry loop. Only committed consumers can authorize a reload. */
export function createLazyMount<T extends LoadableComponent>(
  getLoaded: () => T | null,
  load: (canRecover: () => boolean) => Promise<{ default: T }>
): LazyMount<T> {
  let demand = 0
  let pending: Promise<{ default: T }> | null = null
  const loadForMount = (): Promise<{ default: T }> => {
    pending ??= load(() => demand > 0).finally(() => {
      pending = null
    })
    return pending
  }
  const retain = (): (() => void) => {
    demand += 1
    return () => {
      demand -= 1
    }
  }
  // Pin the type above Suspense, but never carry React.lazy's cached rejection across Retry.
  const forMount = (): LoadableComponent => getLoaded() ?? lazy(loadForMount)
  function WithFallback({ fallback, recoveryEnabled = true, ...props }: MountProps<T>) {
    const [Component] = useState(forMount)
    useLayoutEffect(() => (recoveryEnabled ? retain() : undefined), [recoveryEnabled])
    return (
      <Suspense fallback={fallback}>
        <Component {...props} />
      </Suspense>
    )
  }
  WithFallback.getPending = () => pending
  return WithFallback
}
