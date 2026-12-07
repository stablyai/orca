import { describe, expect, it, vi } from 'vitest'
import { logPluginPanelEviction } from './plugin-panel-eviction-log'

function service(known: string[]): {
  lines: { pluginKey: string; level: string; line: string }[]
  getDiscovered: () => readonly { pluginKey?: string }[]
  captureLog: (pluginKey: string) => (level: 'info' | 'warn' | 'error', line: string) => void
} {
  const lines: { pluginKey: string; level: string; line: string }[] = []
  return {
    lines,
    getDiscovered: () => known.map((pluginKey) => ({ pluginKey })),
    captureLog: vi.fn((pluginKey: string) => (level: string, line: string) => {
      lines.push({ pluginKey, level, line })
    })
  }
}

describe('logPluginPanelEviction', () => {
  it("writes the reason to a known plugin's log", () => {
    const host = service(['samples.kept'])
    const note = { pluginKey: 'samples.kept', panelId: 'board', reason: 'timeout' }
    expect(logPluginPanelEviction(host, note)).toBe(true)
    expect(host.lines).toEqual([
      {
        pluginKey: 'samples.kept',
        level: 'info',
        line: '[panel] board: hidden page closed because it stayed hidden too long; it loads again when shown'
      }
    ])
  })

  it('keeps the eviction note when a discovered plugin becomes invalid', () => {
    const host = service([])
    host.getDiscovered = () => [
      { pluginKey: 'samples.broken', rootDir: '/unused', error: 'invalid manifest', isDev: false }
    ]
    expect(
      logPluginPanelEviction(host, {
        pluginKey: 'samples.broken',
        panelId: 'board',
        reason: 'changed'
      })
    ).toBe(true)
    expect(host.lines.map((entry) => entry.pluginKey)).toEqual(['samples.broken'])
  })

  it('logs a crash or a missed heartbeat as a warning', () => {
    const host = service(['samples.kept'])
    logPluginPanelEviction(host, { pluginKey: 'samples.kept', panelId: 'board', reason: 'crashed' })
    logPluginPanelEviction(host, {
      pluginKey: 'samples.kept',
      panelId: 'board',
      reason: 'unresponsive'
    })
    expect(host.lines.map((entry) => entry.level)).toEqual(['warn', 'warn'])
  })

  it('ignores a plugin Orca does not know, without opening a log for it', () => {
    const host = service([])
    const note = { pluginKey: 'samples.gone', panelId: 'board', reason: 'limit' }
    expect(logPluginPanelEviction(host, note)).toBe(false)
    expect(host.captureLog).not.toHaveBeenCalled()
  })

  it.each([
    { pluginKey: 'not a key', panelId: 'board', reason: 'limit' },
    { pluginKey: 'samples.kept', panelId: '../board', reason: 'limit' },
    { pluginKey: 'samples.kept', panelId: 'board', reason: 'bored' },
    { pluginKey: 'samples.kept', panelId: 'board', reason: 'limit', line: 'forged' },
    null
  ])('refuses a malformed note %#', (args) => {
    const host = service(['samples.kept'])
    expect(logPluginPanelEviction(host, args)).toBe(false)
    expect(host.lines).toEqual([])
  })
})
