import { describe, expect, it, vi } from 'vitest'
import {
  WslCodexAccountHistoryLaunches,
  type WslAccountHistoryDependencies
} from './wsl-codex-account-history'
import { resolveWslCodexSessionSourceHome } from '../rollouts/codex-session-source-home'
import { WslGuestProcessError } from '../../../wsl/execution/wsl-guest-node-helper'

describe('WslCodexAccountHistoryLaunches', () => {
  it('imports a case-matched distro source only after its launch pass settles', async () => {
    const helperArgs: string[][] = []
    const dependencies: WslAccountHistoryDependencies = {
      runCancellableHelper: async ({ helperArgs: args }) => {
        helperArgs.push([...args])
        return {
          close: () => {},
          write: async () => {},
          ready: Promise.resolve(true),
          result: Promise.resolve(
            JSON.stringify({ result: args[0] === 'share' ? 'shared' : 'imported' })
          )
        }
      },
      requireRunning: async () => {},
      hasMarkers: async () => false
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

  it('invalidates a pending import before its helper can start', async () => {
    const helperArgs: string[][] = []
    let signal: AbortSignal | undefined
    let finishSetup: () => void = () => {}
    const waiting = new Promise<void>((resolve) => (finishSetup = resolve))
    const dependencies: WslAccountHistoryDependencies = {
      runCancellableHelper: async (args) => {
        if (args.helperArgs[0] === 'import') {
          signal = args.signal
          await waiting
          signal?.throwIfAborted()
        }
        helperArgs.push([...args.helperArgs])
        return {
          close: () => {},
          write: async () => {},
          ready: Promise.resolve(true),
          result: Promise.resolve(
            JSON.stringify({ result: args.helperArgs[0] === 'unshare' ? 'unshared' : 'imported' })
          )
        }
      },
      requireRunning: async () => {},
      hasMarkers: async () => false
    }
    const history = new WslCodexAccountHistoryLaunches(dependencies)
    const target = {
      distro: 'Ubuntu',
      sourceHome: '/mnt/history/.codex',
      storeHome: '/home/orca/.codex'
    }

    history.importSource(target)
    await vi.waitFor(() => expect(signal).toBeDefined())
    history.cancelImports(() => false)
    expect(signal?.aborted).toBe(true)
    finishSetup()
    await history.run({ ...target, accountHome: '/home/orca/account', shared: false })
    expect(helperArgs).toEqual([['unshare', '/home/orca/account', target.storeHome]])
  })

  it('retries unsharing when the guest executable disappeared before the pass ran', async () => {
    let starts = 0
    const history = new WslCodexAccountHistoryLaunches({
      runCancellableHelper: async () => {
        starts += 1
        return {
          close: () => {},
          write: async () => {},
          ready: Promise.resolve(starts > 1),
          result:
            starts === 1
              ? Promise.reject(new WslGuestProcessError('missing runtime', 127))
              : Promise.resolve(JSON.stringify({ result: 'unshared' }))
        }
      },
      requireRunning: async () => {},
      hasMarkers: async () => false
    })
    const target = {
      distro: 'Ubuntu',
      accountHome: '/home/orca/account',
      storeHome: '/home/orca/.codex',
      shared: false
    }
    await history.run(target, { forLaunch: true })
    expect(starts).toBe(2)
    await history.run(target, { forLaunch: true })
    expect(starts).toBe(2)
  })
})
