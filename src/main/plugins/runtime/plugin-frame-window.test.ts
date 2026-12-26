import { describe, expect, it, vi } from 'vitest'

const windows = vi.hoisted(() => [
  { windowKey: 'main', kind: 'main', trust: 'full', webContentsId: 1 },
  { windowKey: 'window-b', kind: 'workspace', trust: 'full', webContentsId: 2 },
  { windowKey: 'dashboard', kind: 'dashboard', trust: 'companion', webContentsId: 3 }
])

vi.mock('../../window/app-window-registry', () => ({ appWindows: () => windows }))

import { pluginFrameWindowOf } from './plugin-frame-window'

describe('pluginFrameWindowOf', () => {
  it('names only a secondary full window; main and anything else keep main focus', () => {
    expect(pluginFrameWindowOf(2)).toBe('window-b')
    expect(pluginFrameWindowOf(1)).toBeNull()
    expect(pluginFrameWindowOf(3)).toBeNull()
    expect(pluginFrameWindowOf(99)).toBeNull()
  })
})
