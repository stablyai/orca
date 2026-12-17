import { expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../daemon/providers/adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../daemon/providers/routing/daemon-pty-router'
import { collectSessionInfos } from './local-pty-boot-inventory'

it('keeps live rows but withholds absence proof when one daemon never answers', async () => {
  const current = new DaemonPtyAdapter({ socketPath: 'current', tokenPath: 'unused' })
  const legacy = new DaemonPtyAdapter({
    socketPath: 'legacy',
    tokenPath: 'unused',
    protocolVersion: 1
  })
  const provider = new DaemonPtyRouter({ current, legacy: [legacy] })
  const id = 'folder:project@@session'
  current.listSessions = async () => [
    {
      sessionId: id,
      pid: 20,
      isAlive: true,
      state: 'running',
      shellState: 'ready',
      cwd: null,
      cols: 80,
      rows: 24,
      createdAt: 1
    }
  ]
  legacy.listSessions = () => new Promise(() => {})
  vi.useFakeTimers()
  try {
    const rows: string[] = []
    const first = Promise.withResolvers<void>()
    const listing = collectSessionInfos(provider, new AbortController().signal, (sessions) => {
      rows.push(...sessions.map((s) => s.sessionId))
      first.resolve()
    })
    await first.promise
    expect(rows).toEqual(['folder:project@@session'])
    await vi.runAllTimersAsync()
    expect(await listing).toMatchObject({ complete: false, sessions: [{ sessionId: id }] })
  } finally {
    vi.useRealTimers()
    provider.dispose()
  }
})
