// A pane parked because the host has no process for its terminal says so: it is not an outage, so it
// shows no "Down for" clock and no network hint, and it keeps that copy past the automatic window.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { VisiblePtyRecoveryState } from './terminal-remote-runtime-recovery-ui-state'

vi.mock('@/store/index', () => ({ useAppStore: vi.fn() }))

async function renderBanner(
  recovery: Pick<VisiblePtyRecoveryState, 'phase' | 'cause' | 'waiting' | 'waitReason'>
): Promise<string> {
  const { TerminalRemoteRuntimeReconnectBanner } =
    await import('./TerminalRemoteRuntimeReconnectBanner')
  return renderToStaticMarkup(
    createElement(TerminalRemoteRuntimeReconnectBanner, {
      recovery,
      serverName: 'build-box',
      onReconnect: () => {},
      downSince: 1_700_000_000_000,
      tailscaleHost: 'build-box.example.ts.net'
    })
  )
}

describe('the recovery card for a terminal the host has no process for', () => {
  it.each(['recovering', 'disconnected'] as const)('names the terminal while %s', async (phase) => {
    const html = await renderBanner({ phase, waiting: true, waitReason: 'no-pty' })
    expect(html).toContain('Terminal not found on build-box')
    expect(html).toContain('Reconnect')
    expect(html).not.toContain('Down for')
    expect(html).not.toContain('Tailscale')
    expect(html).not.toContain('build-box.example.ts.net')
  })

  it('still counts down time for a pane that is retrying', async () => {
    const html = await renderBanner({ phase: 'recovering', cause: 'connection' })
    expect(html).toContain('Down for')
    expect(html).toContain('build-box.example.ts.net')
  })
})
