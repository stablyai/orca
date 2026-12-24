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

  const description = (): string => toast.mock.calls.at(-1)?.[1].description

  it('names the projects the move left on this computer, and what the user can do', async () => {
    const show = await load()
    const names: Record<string, string> = { app: 'app', site: 'site' }
    show(
      [
        record('Ubuntu', {
          kind: 'moved',
          migrationId: 'm1',
          skipped: [
            { id: 'app', reason: 'host-path-conflict' },
            { id: 'site', reason: 'move-path-duplicate' }
          ]
        })
      ],
      (id) => names[id]
    )
    expect(description()).toBe(
      'They open from the host now. The sidebar lists them under Moved to WSL hosts. 2 projects stayed on this computer because their folder is already a project on the WSL host: app, site. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the Ubuntu host, then use Move projects on that host in Settings.'
    )
  })

  it('counts projects past the stored list without giving them a reason', async () => {
    const show = await load()
    show([
      record('Ubuntu', {
        kind: 'moved',
        migrationId: 'm1',
        skipped: [{ id: 'a', reason: 'host-path-conflict' }],
        skippedMore: 2
      })
    ])
    expect(description()).toContain('1 project stayed on this computer because its folder')
    expect(description()).toContain('2 more projects also stayed on this computer.')
  })

  it('counts past the names it shows, and before the lists load', async () => {
    const show = await load()
    const skipped = ['a', 'b', 'c', 'd'].map((id) => ({
      id,
      reason: 'host-path-conflict' as const
    }))
    const notice = { kind: 'moved' as const, migrationId: 'm1', skipped }
    show([record('Ubuntu', notice)], (id) => id.toUpperCase())
    expect(description()).toContain(
      '4 projects stayed on this computer because their folder is already a project on the WSL host: A, B, C and 1 more.'
    )
    show([record('Ubuntu', notice)])
    expect(description()).toContain(
      '4 projects stayed on this computer because their folder is already a project on the WSL host. Remove'
    )
  })

  it('says one project in the singular', async () => {
    const show = await load()
    show(
      [
        record('Ubuntu', {
          kind: 'moved',
          migrationId: 'm1',
          skipped: [{ id: 'app', reason: 'host-path-conflict' }]
        })
      ],
      () => 'app'
    )
    expect(description()).toContain(
      '1 project stayed on this computer because its folder is already a project on the WSL host: app.'
    )
  })

  it('says which projects stay when nothing could move', async () => {
    const show = await load()
    show(
      [
        record('Ubuntu', {
          kind: 'left-behind',
          skipped: [{ id: 'app', reason: 'host-path-conflict' }]
        })
      ],
      () => 'app'
    )
    const [title, options] = toast.mock.calls.at(-1) ?? []
    expect(title).toBe('Some Ubuntu projects stay on this computer.')
    expect(options.description).toBe(
      '1 project stayed on this computer because its folder is already a project on the WSL host: app. Remove the copy you don’t need. To keep this computer’s copy instead, first remove the project on the Ubuntu host, then use Move projects on that host in Settings.'
    )
  })

  it('asks for names a left-behind notice is still missing', async () => {
    const show = await load()
    const { wslAutoMoveNoticesGainNames } = await import('./wsl-move-auto-move-notice')
    const notice = {
      kind: 'left-behind' as const,
      skipped: [{ id: 'app', reason: 'host-path-conflict' as const }]
    }
    show([record('Ubuntu', notice)])
    expect(wslAutoMoveNoticesGainNames(() => 'app')).toBe(true)
    show([record('Ubuntu', notice)], () => 'app')
    expect(wslAutoMoveNoticesGainNames(() => 'app')).toBe(false)
  })

  it('says only what moved when nothing was left', async () => {
    const show = await load()
    show([record('Ubuntu', { kind: 'moved', migrationId: 'm1' })])
    expect(description()).toBe(
      'They open from the host now. The sidebar lists them under Moved to WSL hosts.'
    )
  })
})
