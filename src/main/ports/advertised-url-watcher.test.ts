import { describe, expect, it, vi } from 'vitest'
import { AdvertisedUrlWatcher } from './advertised-url-watcher'

describe('AdvertisedUrlWatcher scan-driven evictions', () => {
  it('does not emit a change event when a scan reconciles and drops an unmatched external URL', () => {
    const watcher = new AdvertisedUrlWatcher({ now: () => 1_000 })
    const onDidChange = vi.fn()
    watcher.onDidChange(onDidChange)

    watcher.bindPty('pty-1', 'wt-1')
    onDidChange.mockClear()

    watcher.ingest('pty-1', 'https://github.com/stablyai/orca/pull/1\n')
    expect(onDidChange).toHaveBeenCalledTimes(1)
    expect(onDidChange).toHaveBeenLastCalledWith({ worktreeId: 'wt-1', port: 443 })
    onDidChange.mockClear()

    // First scan consumes the startup-absence allowance without evicting.
    watcher.reconcileWorkspaces(new Map([['wt-1', []]]), true)
    expect(watcher.lookup('wt-1', 443)).toBeDefined()
    expect(onDidChange).not.toHaveBeenCalled()

    // Second scan drops the unbacked entry; the scanner itself must not trigger another rescan.
    watcher.reconcileWorkspaces(new Map([['wt-1', []]]), true)
    expect(watcher.lookup('wt-1', 443)).toBeUndefined()
    expect(onDidChange).not.toHaveBeenCalled()
  })

  it('does not emit a change event when lookup or SSH reconciliation evicts a stale listener PID', () => {
    const watcher = new AdvertisedUrlWatcher({ now: () => 1_000 })
    const onDidChange = vi.fn()
    watcher.onDidChange(onDidChange)

    watcher.bindPty('pty-local', 'wt-local')
    watcher.ingest('pty-local', 'http://localhost:3000\n')
    expect(watcher.lookup('wt-local', 3000, 100)?.origin).toBe('http://localhost:3000')
    onDidChange.mockClear()

    // A replaced listener PID evicts during scan enrichment without emitting a new scan trigger.
    expect(watcher.lookup('wt-local', 3000, 200)).toBeUndefined()
    expect(onDidChange).not.toHaveBeenCalled()

    watcher.bindPty('pty-ssh', 'wt-ssh', 'ssh-conn-1')
    watcher.ingest('pty-ssh', 'http://localhost:4000\n')
    expect(watcher.lookupBest(['wt-ssh'], 4000, 300)?.origin).toBe('http://localhost:4000')
    onDidChange.mockClear()

    expect(watcher.lookupBest(['wt-ssh'], 4000, 400)).toBeUndefined()
    expect(onDidChange).not.toHaveBeenCalled()

    watcher.ingest('pty-ssh', 'https://example.com/path\n')
    onDidChange.mockClear()
    watcher.reconcileScan(['wt-ssh'], [])
    watcher.reconcileScan(['wt-ssh'], [])
    expect(watcher.lookupBest(['wt-ssh'], 443)).toBeUndefined()
    expect(onDidChange).not.toHaveBeenCalled()
  })

  it('still emits change events for PTY exit, worktree removal, and explicit invalidation', () => {
    const watcher = new AdvertisedUrlWatcher({ now: () => 1_000 })
    const onDidChange = vi.fn()
    watcher.onDidChange(onDidChange)

    watcher.bindPty('pty-1', 'wt-1')
    watcher.ingest('pty-1', 'http://localhost:3000\n')
    onDidChange.mockClear()

    watcher.invalidate('wt-1', 3000)
    expect(onDidChange).toHaveBeenCalledWith({ worktreeId: 'wt-1', port: 3000 })

    watcher.ingest('pty-1', 'http://localhost:3001\n')
    onDidChange.mockClear()
    watcher.unbindPty('pty-1')
    expect(onDidChange).toHaveBeenCalledWith({ worktreeId: 'wt-1', port: 3001 })

    watcher.bindPty('pty-2', 'wt-2')
    watcher.ingest('pty-2', 'http://localhost:3002\n')
    onDidChange.mockClear()
    watcher.forgetWorktree('wt-2')
    expect(onDidChange).toHaveBeenCalledWith({ worktreeId: 'wt-2', port: 3002 })
  })
})
