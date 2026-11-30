import { describe, expect, it, vi } from 'vitest'
import {
  WslCodexAccountHistoryLaunches,
  type WslAccountHistoryDependencies
} from './wsl-codex-account-history'
import { resolveWslCodexSessionSourceHome } from '../rollouts/codex-session-source-home'

describe('WslCodexAccountHistoryLaunches', () => {
  it('imports a case-matched distro source only after its launch pass settles', async () => {
    const helperArgs: string[][] = []
    const dependencies: WslAccountHistoryDependencies = {
      runHelper: async ({ helperArgs: args }) => {
        helperArgs.push(args)
        return JSON.stringify({
          result: args[0] === 'import' ? 'imported' : 'shared',
          pendingDir: '/home/orca/.local/share/orca/codex-index-pending'
        })
      },
      runCancellableHelper: async ({ helperArgs: args }) => {
        helperArgs.push(args)
        return { close: vi.fn(), result: Promise.resolve(JSON.stringify({ result: 'imported', pendingDir: '/home/orca/.local/share/orca/codex-index-pending' })) }
      },
      requireRunning: async () => {},
      subscribeStops: () => () => {}
    }
    const history = new WslCodexAccountHistoryLaunches(dependencies)
    const sourceHome = resolveWslCodexSessionSourceHome(
      { codexSessionSourceHome: { wsl: { Ubuntu: '/mnt/history/.codex' } } },
      'ubuntu'
    )
    expect(sourceHome).toBe('/mnt/history/.codex')

    const launch = history.run(
      {
        distro: 'ubuntu',
        accountHome: '/home/orca/.codex-accounts/a',
        storeHome: '/home/orca/.codex',
        shared: true
      },
      { forLaunch: true }
    )
    history.importSource({
      distro: 'Ubuntu',
      sourceHome: sourceHome!,
      storeHome: '/home/orca/.codex'
    })

    await launch
    await vi.waitFor(() => {
      expect(helperArgs.map((args) => args.slice(0, 3))).toEqual([
        ['share', '/home/orca/.codex-accounts/a', '/home/orca/.codex'],
        ['import', '/mnt/history/.codex', '/home/orca/.codex']
      ])
    })
  })

  it('closes the active import channel without starting another guest command', async () => {
    const helperArgs: string[][] = []
    let closeImport: (() => void) | undefined
    const dependencies: WslAccountHistoryDependencies = {
      runHelper: async ({ helperArgs: args }) => {
        helperArgs.push(args)
        return JSON.stringify({ result: 'shared', pendingDir: '/home/orca/.local/share/orca' })
      },
      runCancellableHelper: async ({ helperArgs: args }) => {
        helperArgs.push(args)
        let finish: (value: string) => void = () => {}
        const result = new Promise<string>((resolve) => (finish = resolve))
        closeImport = () => finish(JSON.stringify({ result: 'stopped', pendingDir: '/home/orca/.local/share/orca' }))
        return { close: () => closeImport?.(), result }
      },
      requireRunning: async () => {},
      subscribeStops: () => () => {}
    }
    const history = new WslCodexAccountHistoryLaunches(dependencies)
    const target = {
      distro: 'Ubuntu',
      sourceHome: '/mnt/history/.codex',
      storeHome: '/home/orca/.codex'
    }

    history.importSource(target)
    await vi.waitFor(() =>
      expect(helperArgs.map((args) => args.slice(0, 3))).toEqual([
        ['import', target.sourceHome, target.storeHome]
      ])
    )
    history.cancelImportForDistro(target.distro.toLowerCase())
    await vi.waitFor(() =>
      expect(helperArgs.map((args) => args.slice(0, 3))).toEqual([
        ['import', target.sourceHome, target.storeHome]
      ])
    )
    closeImport?.()
  })
})
