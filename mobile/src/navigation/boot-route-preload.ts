import { createElement, useEffect, useState, type ComponentType } from 'react'
import { matchesRoutePattern } from '../mobile-web-shell/routing/page-route-policy'

type RouteComponent = ComponentType<Record<string, unknown>>
type RouteModule = { default: RouteComponent }
type Preload = () => Promise<unknown>

const layouts: Preload[] = []
const screens: { pattern: string; preload: Preload; isLoaded: () => boolean }[] = []

export function bootRoute(
  load: () => Promise<RouteModule>,
  /** 'layout', the screen's route pattern, or null for an entry the page never preloads. */
  scope: string | null
): RouteModule {
  let loaded: RouteComponent | null = null
  let pending: Promise<RouteModule> | null = null
  const preload = (): Promise<RouteModule> =>
    (pending ??= load().then(
      (module) => {
        loaded = module.default
        return module
      },
      (error: unknown) => {
        // Let the route import again rather than replay this failure.
        pending = null
        throw error
      }
    ))
  // Not React.lazy: React keeps a suspended screen hidden for 300 ms, even once its code is here.
  function BootRoute(props: Record<string, unknown>) {
    const [Route, setRoute] = useState(() => loaded)
    const [failure, setFailure] = useState<{ error: unknown } | null>(null)
    useEffect(() => {
      if (Route === null) {
        preload().then(
          (module) => setRoute(() => module.default),
          (error: unknown) => setFailure({ error })
        )
      }
    }, [Route])
    if (failure !== null) {
      throw failure.error
    }
    return Route === null ? null : createElement(Route, props)
  }
  if (scope === 'layout') {
    layouts.push(preload)
  } else if (scope !== null) {
    screens.push({ pattern: scope, preload, isLoaded: () => loaded !== null })
  }
  return { default: BootRoute }
}

// Every page route sits under every page layout, so all layouts load. A route whose preload failed imports again.
export async function preloadBootRoutes(pathname: string): Promise<void> {
  const matching = screens.filter(({ pattern }) => matchesRoutePattern(pathname, pattern))
  // Expo Router prefers a fixed route over a catch-all one.
  const fixed = matching.filter(
    ({ pattern }) => !pattern.split('/').some((segment) => segment.startsWith('[...'))
  )
  await Promise.allSettled([
    ...layouts.map((preload) => preload()),
    ...(fixed.length > 0 ? fixed : matching).map(({ preload }) => preload())
  ])
}

export function unloadedScreens(patterns: readonly string[]) {
  return patterns.flatMap((pattern) =>
    screens.filter((screen) => screen.pattern === pattern && !screen.isLoaded())
  )
}
