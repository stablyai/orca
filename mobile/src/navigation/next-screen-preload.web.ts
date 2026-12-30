import { useEffect } from 'react'
import { unloadedScreens } from './boot-route-preload'

// As long as the longest slide, so nothing is still moving.
const QUIET_MS = 300

// Where each screen leads, likeliest first.
const NEXT_SCREENS: Record<string, readonly string[]> = {
  '[hostId]/index': [
    '/h/[hostId]/session/[worktreeId]',
    '/h/[hostId]/tasks',
    '/h/[hostId]/automations',
    '/h/[hostId]/accounts',
    '/h/[hostId]/mcp'
  ],
  '[hostId]/session/[worktreeId]': [
    '/h/[hostId]/source-control/[worktreeId]',
    '/h/[hostId]/files/[worktreeId]',
    '/h/[hostId]/files/preview/[worktreeId]',
    '/h/[hostId]/items/[worktreeId]',
    '/h/[hostId]/agent-history/[worktreeId]',
    '/h/[hostId]/review/[worktreeId]'
  ],
  '[hostId]/source-control/[worktreeId]': ['/h/[hostId]/review/[worktreeId]'],
  '[hostId]/files/[worktreeId]': ['/h/[hostId]/files/preview/[worktreeId]']
}

// Written into the page by its build: each screen's scripts in the order they run, as positions in `names`.
function readRouteScripts(): {
  names: readonly string[]
  routes: Record<string, readonly number[]>
} {
  const written = document.getElementById('orca-route-scripts')?.textContent
  return written ? JSON.parse(written) : { names: [], routes: {} }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Reads a script without running it. */
function readAhead(src: string): Promise<void> {
  const link = document.createElement('link')
  // Safari before 17 never answers this link; running the script reads it there.
  if (!link.relList.supports('modulepreload')) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    link.rel = 'modulepreload'
    link.href = src
    link.onload = link.onerror = () => {
      link.remove()
      resolve()
    }
    document.head.append(link)
  })
}

// Running a script blocks the page, so they run one at a time, each only once no finger is down and nothing has
// scrolled, been typed or changed on screen for a while. A terminal's canvas changes nothing this can see.
async function runWhileQuiet(
  screens: readonly { scripts: readonly string[]; preload: () => Promise<unknown> }[],
  signal: AbortSignal
): Promise<void> {
  let lastActivity = performance.now()
  let fingers = 0
  const note = () => {
    lastActivity = performance.now()
  }
  const noteTouch = (event: TouchEvent) => {
    fingers = event.touches.length
    note()
  }
  const listen = { capture: true, passive: true, signal }
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
    document.addEventListener(type, noteTouch, listen)
  }
  for (const type of ['scroll', 'keydown', 'input'] as const) {
    document.addEventListener(type, note, listen)
  }
  const observer = new MutationObserver(note)
  observer.observe(document.body, { childList: true, characterData: true, subtree: true })
  signal.addEventListener('abort', () => observer.disconnect())

  // At least one timer, so a touch that waited on the last script is seen before the next one runs.
  const quiet = async () => {
    let wait = 0
    do {
      await sleep(wait)
      wait = fingers > 0 ? QUIET_MS : lastActivity + QUIET_MS - performance.now()
    } while (wait > 0 && !signal.aborted)
  }
  await quiet()
  if (signal.aborted) {
    return
  }
  await Promise.all([...new Set(screens.flatMap(({ scripts }) => scripts))].map(readAhead))
  for (const { scripts, preload } of screens) {
    for (const src of scripts) {
      await quiet()
      if (signal.aborted) {
        return
      }
      // A script that fails here says nothing; opening its screen reports it.
      await import(src).catch(() => undefined)
    }
    await preload().catch(() => undefined)
  }
}

/** While the page rests on `routeName`, loads the code of the screens it leads to, so they open the moment they are tapped. */
export function useNextScreenPreload(routeName: string | undefined): void {
  useEffect(() => {
    const next = unloadedScreens(NEXT_SCREENS[routeName ?? ''] ?? [])
    if (next.length === 0) {
      return
    }
    const { names, routes } = readRouteScripts()
    const screens = next.map(({ pattern, preload }) => ({
      preload,
      scripts: (routes[pattern] ?? []).map((position) => `/assets/${names[position]}`)
    }))
    const stop = new AbortController()
    void runWhileQuiet(screens, stop.signal).finally(() => stop.abort())
    return () => stop.abort()
  }, [routeName])
}
