// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpenInMainWindowRequest } from '../../../../../shared/window-ownership/main-window-view-request'
import { parseOpenInMainWindowRequest } from '../../../../../shared/window-ownership/main-window-view-request'
import type { PreloadWindowKind } from '../../../../../shared/window-ownership/window-identity-arguments'
import { installMainWindowViewRoutingListener } from '@/runtime/window-ownership/open-app-view-in-main-window'
import { useAppStore } from '@/store/index'
import { openAttentionUpdate } from './attention-open-update'

const initial = useAppStore.getState()

function setWindowApi(
  kind: PreloadWindowKind,
  ui?: {
    openInMainWindow?: ReturnType<typeof vi.fn>
    onOpenMainView?: (cb: (req: OpenInMainWindowRequest) => void) => () => void
  }
): void {
  Reflect.set(window, 'api', {
    ownership: {
      windowKey: kind === 'main' ? 'main' : `${kind}-1`,
      windowKind: kind
    },
    ...(ui ? { ui } : {})
  })
}

afterEach(() => {
  Reflect.deleteProperty(window, 'api')
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

describe("openAttentionUpdate('app')", () => {
  it.each<PreloadWindowKind>(['project', 'bot'])(
    'routes Open to the main window from a %s window instead of only uncollapsing locally',
    (kind) => {
      const openInMainWindow = vi.fn(async () => ({ ok: true }))
      setWindowApi(kind, { openInMainWindow })
      const setUpdateCardCollapsed = vi.fn()
      const state = {
        ...useAppStore.getState(),
        setUpdateCardCollapsed
      }

      openAttentionUpdate('app', state, false)

      expect(openInMainWindow).toHaveBeenCalledWith({ view: 'app-update' })
      expect(setUpdateCardCollapsed).not.toHaveBeenCalled()
    }
  )

  it('uncollapses the update card in the main window when main receives the routed app-update request', () => {
    expect(parseOpenInMainWindowRequest({ view: 'app-update' })).toEqual({ view: 'app-update' })

    let handler: ((request: OpenInMainWindowRequest) => void) | null = null
    setWindowApi('main', {
      onOpenMainView: (cb) => {
        handler = cb
        return () => {
          handler = null
        }
      }
    })
    useAppStore.setState({ updateCardCollapsed: true })

    const unsubs: (() => void)[] = []
    installMainWindowViewRoutingListener(unsubs)
    expect(handler).not.toBeNull()
    handler!({ view: 'app-update' })

    expect(useAppStore.getState().updateCardCollapsed).toBe(false)
    for (const unsub of unsubs) {
      unsub()
    }
  })
})
