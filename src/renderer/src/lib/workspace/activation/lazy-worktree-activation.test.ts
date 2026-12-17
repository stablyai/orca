import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { invalidateWorkspaceNavigation, navigateHistoryStep } from './deferred-workspace-navigation'
import { loadWorktreeActivation } from './lazy-worktree-activation'

vi.mock('./worktree-activation', () => {
  throw new TypeError('Failed to fetch dynamically imported module: /assets/worktree-activation.js')
})

afterEach(() => {
  invalidateWorkspaceNavigation()
  vi.unstubAllGlobals()
})

it.each([false, true])(
  'recovery after cancelled Back requires another live consumer (%s)',
  async (shared) => {
    const effects: string[] = []
    const win = new EventTarget()
    vi.stubGlobal(
      'window',
      Object.assign(win, {
        sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        api: {
          app: {
            awaitBeforeUnloadCheckpoint: async () => {
              effects.push('checkpoint')
            }
          }
        },
        location: {
          reload() {
            effects.push('reload')
            win.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT))
          }
        }
      })
    )
    const bridge = new AbortController()
    navigateHistoryStep(() => 'needs-activation', bridge.signal)
    const load = loadWorktreeActivation(() => shared)
    bridge.abort()
    await expect(load).rejects.toThrow()
    expect(effects).toEqual(shared ? ['checkpoint', 'reload'] : [])
  }
)
