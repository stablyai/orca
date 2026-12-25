import {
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
type MountState =
  | { status: 'pending' }
  | { status: 'loaded'; Component: LoadableComponent }
  | { status: 'error'; error: unknown }

const PENDING: MountState = { status: 'pending' }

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
  const initMount = (): MountState => {
    const loaded = getLoaded()
    if (loaded) {
      return { status: 'loaded', Component: loaded }
    }
    // Start before commit so placeholder refs see getPending(); swallow if this render never commits.
    void loadForMount().catch(() => undefined)
    return PENDING
  }
  function WithFallback({ fallback, recoveryEnabled = true, ...props }: MountProps<T>) {
    const [state, setState] = useState<MountState>(initMount)
    useLayoutEffect(() => (recoveryEnabled ? retain() : undefined), [recoveryEnabled])
    useLayoutEffect(() => {
      if (state.status !== 'pending') {
        return
      }
      const loaded = getLoaded()
      if (loaded) {
        setState({ status: 'loaded', Component: loaded })
        return
      }
      let active = true
      void loadForMount().then(
        (module) => {
          if (active) {
            setState({ status: 'loaded', Component: module.default })
          }
        },
        (error: unknown) => {
          if (active) {
            setState({ status: 'error', error })
          }
        }
      )
      return () => {
        active = false
      }
    }, [state.status])
    if (state.status === 'error') {
      throw state.error
    }
    if (state.status === 'pending') {
      return fallback
    }
    const { Component } = state
    return (
      <Suspense fallback={fallback}>
        <Component {...props} />
      </Suspense>
    )
  }
  WithFallback.getPending = () => pending
  return WithFallback
}
