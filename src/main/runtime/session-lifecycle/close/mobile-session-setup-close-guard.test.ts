import { describe, expect, it } from 'vitest'
import { assertSetupTabMayClose } from './mobile-session-setup-close-guard'

const guard = (overrides: { pinned?: boolean; leafId?: string } = {}) => ({
  autoCloseSetup: {
    isPinned: () => overrides.pinned === true,
    leafId: overrides.leafId ?? 'leaf-setup',
    ptyId: 'pty-setup'
  }
})
const pane = (parentTabId: string, leafId: string, ptyId: string | null = null) => ({
  type: 'terminal',
  id: `${parentTabId}::${leafId}`,
  parentTabId,
  leafId,
  ptyId
})
const shell = pane('tab-shell', 'leaf-shell', 'pty-shell')
const closes = (options: ReturnType<typeof guard>, rows: ReturnType<typeof pane>[]) =>
  (() => assertSetupTabMayClose(options, rows, 'tab-setup')) satisfies () => void

describe('assertSetupTabMayClose', () => {
  it('lets a lone Setup pane with another tab close', () => {
    expect(closes(guard(), [pane('tab-setup', 'leaf-setup', 'pty-setup'), shell])).not.toThrow()
  })

  it('refuses a Setup tab split into two panes while another tab exists', () => {
    const rows = [pane('tab-setup', 'leaf-setup', 'pty-setup'), pane('tab-setup', 'leaf-2'), shell]
    expect(closes(guard(), rows)).toThrow('setup_tab_kept')
  })

  it.each([
    ['it is the only tab', [pane('tab-setup', 'leaf-setup')], guard()],
    ['it is pinned', [pane('tab-setup', 'leaf-setup'), shell], guard({ pinned: true })],
    ['its pane is no longer the observed one', [pane('tab-setup', 'leaf-other'), shell], guard()],
    [
      'its pane now runs another process',
      [pane('tab-setup', 'leaf-setup', 'pty-new'), shell],
      guard()
    ]
  ])('refuses when %s', (_name, rows, options) => {
    expect(closes(options, rows)).toThrow('setup_tab_kept')
  })

  it('ignores a close that is not an auto-close', () => {
    expect(() => assertSetupTabMayClose({}, [], 'tab-setup')).not.toThrow()
  })
})
