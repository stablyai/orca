import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

const { toast } = vi.hoisted(() => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn() }) }))
vi.mock('sonner', () => ({ toast }))

const userAction = vi.fn()

function record(
  distro: string,
  notice: WslMoveOrchestratorRecord['notice']
): WslMoveOrchestratorRecord {
  return {
    distro,
    state: { kind: 'done', migrationId: 'm1' },
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    answer: null,
    notice
  }
}

async function load() {
  vi.resetModules()
  return (await import('./wsl-move-auto-move-notice')).showWslAutoMoveNotices
}

describe('the notice for what Orca moved on its own', () => {
  beforeEach(() => {
    toast.mockReset()
    toast.dismiss.mockReset()
    userAction.mockReset()
    vi.stubGlobal('window', { api: { wslMove: { orchestratorUserAction: userAction } } })
  })

  it('keeps one toast per distro, open until the user dismisses it, and reports it seen', async () => {
    const show = await load()
    const moved = record('Ubuntu', { kind: 'moved', migrationId: 'm1' })
    show([moved])
    show([moved])
    const ids = toast.mock.calls.map(([, options]) => options.id)
    expect(ids).toEqual(['wsl-move-auto-notice:ubuntu', 'wsl-move-auto-notice:ubuntu'])
    const options = toast.mock.calls[0][1]
    expect(options.duration).toBe(Infinity)
    options.onDismiss()
    expect(userAction).toHaveBeenCalledWith({ distro: 'Ubuntu', action: 'notice-seen' })
  })

  it('takes the toast down once main clears the notice, reporting nothing', async () => {
    const show = await load()
    show([record('Ubuntu', { kind: 'needs-attention', reason: 'path-conflict' })])
    // Sonner reports a dismissal this window makes through onDismiss too.
    toast.dismiss.mockImplementation(() => toast.mock.calls[0][1].onDismiss())
    show([record('Ubuntu', undefined)])
    expect(toast.dismiss).toHaveBeenCalledWith('wsl-move-auto-notice:ubuntu')
    expect(toast).toHaveBeenCalledTimes(1)
    expect(userAction).not.toHaveBeenCalled()
  })

  it('shows nothing for a move still waiting to be confirmed', async () => {
    const show = await load()
    show([record('Ubuntu', { kind: 'moved', migrationId: 'm1', pending: true })])
    expect(toast).not.toHaveBeenCalled()
    expect(toast.dismiss).not.toHaveBeenCalled()
  })
})
