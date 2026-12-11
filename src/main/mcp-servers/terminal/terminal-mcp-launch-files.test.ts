import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { wslGuestDrivePath } from './terminal-mcp-launch-files'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('a Windows path as a WSL guest opens it', () => {
  it('goes through the drive mount, lowercase letter, forward slashes, spaces kept', () => {
    expect(
      wslGuestDrivePath(
        null,
        'C:\\Users\\Ada B\\AppData\\Roaming\\orca\\wsl-managed-cli\\ab12\\orca-ide'
      )
    ).toBe('/mnt/c/Users/Ada B/AppData/Roaming/orca/wsl-managed-cli/ab12/orca-ide')
    expect(wslGuestDrivePath('Ubuntu', 'D:/data/claude-1.json')).toBe('/mnt/d/data/claude-1.json')
  })

  it('has no guest path for a path off every drive', () => {
    expect(wslGuestDrivePath(null, '\\\\server\\share\\x.json')).toBeNull()
    expect(wslGuestDrivePath(null, '/home/ada/x.json')).toBeNull()
  })
})

describe('launch file sweep and live pane retention', () => {
  it('sweeps only stale unreferenced json files and keeps live referenced ones', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'mcp-launch-sweep-'))
    dirs.push(userData)
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => userData,
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      getCliLauncherPath: () => null,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const launchDir = join(userData, 'mcp-terminal-launch')
    const panesFile = join(userData, 'mcp-terminal-panes.json')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(launchDir, { recursive: true })
    const keptFile = join(launchDir, 'claude-live.json')
    const orphanFile = join(launchDir, 'claude-orphan.json')
    writeFileSync(keptFile, '{}')
    writeFileSync(orphanFile, '{}')
    const oldTime = new Date('2024-01-01T00:00:00Z')
    utimesSync(keptFile, oldTime, oldTime)
    utimesSync(orphanFile, oldTime, oldTime)
    writeFileSync(
      panesFile,
      JSON.stringify({
        version: 1,
        panes: {
          'pty-live-sweep': {
            agent: 'claude',
            workspaceKey: null,
            workspaceId: null,
            wsl: false,
            fingerprint: 'fp-1',
            launchFile: 'claude-live.json'
          }
        }
      })
    )
    vi.resetModules()
    const { registerPty, unregisterPty } = await import('../../memory/pty-registry')
    registerPty({
      ptyId: 'pty-live-sweep',
      worktreeId: null,
      sessionId: 'pty-live-sweep',
      paneKey: null,
      pid: null
    })
    try {
      const { writeTerminalMcpLaunchFile } = await import('./terminal-mcp-launch-files')
      const fresh = await writeTerminalMcpLaunchFile('claude', '{"fresh":true}')
      expect(existsSync(keptFile)).toBe(true)
      expect(existsSync(orphanFile)).toBe(false)
      expect(existsSync(fresh)).toBe(true)
    } finally {
      unregisterPty('pty-live-sweep')
    }
  })

  it('evicts exited panes before live registered panes past the 500-pane cap', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'mcp-panes-evict-'))
    dirs.push(userData)
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => userData,
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      getCliLauncherPath: () => null,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    vi.resetModules()
    const { registerPty, unregisterPty } = await import('../../memory/pty-registry')
    registerPty({
      ptyId: 'pty-long-lived',
      worktreeId: null,
      sessionId: 'pty-long-lived',
      paneKey: null,
      pid: null
    })
    try {
      const { terminalMcpPanes } = await import('./terminal-mcp-panes')
      const pane = {
        agent: 'claude',
        workspaceKey: null,
        workspaceId: null,
        wsl: false,
        fingerprint: 'fp-old'
      }
      terminalMcpPanes.record('pty-long-lived', pane)
      for (let i = 0; i < 520; i += 1) {
        terminalMcpPanes.record(`pty-short-${i}`, { ...pane, fingerprint: `fp-${i}` })
      }
      const all = await terminalMcpPanes.all()
      expect(all.size).toBe(500)
      expect(all.has('pty-long-lived')).toBe(true)
      expect(all.has('pty-short-0')).toBe(false)
      await vi.waitFor(() =>
        expect(existsSync(join(userData, 'mcp-terminal-panes.json'))).toBe(true)
      )
    } finally {
      unregisterPty('pty-long-lived')
    }
  })
})
