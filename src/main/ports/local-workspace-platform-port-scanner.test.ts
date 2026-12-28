import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerPty, unregisterPty } from '../memory/pty-registry'
import {
  attributePortsToWorkspaces,
  normalizeWorkspacePortProbes
} from './local-workspace-port-attribution'
import {
  parseNetstatListeningOutput,
  scanPlatformListeningPorts
} from './local-workspace-platform-port-scanner'

type WinProcessRow = {
  pid: number
  ppid: number
  name: string
  command: string
  creationTimeMs?: number
}

const winTestHost = vi.hoisted((): { netstatOutput: string; rows: WinProcessRow[] } => ({
  netstatOutput: '',
  rows: []
}))

vi.mock('./port-scan-command-client', () => ({
  runPortScanCommand: async () => ({ stdout: winTestHost.netstatOutput, spawnMs: 5 })
}))

vi.mock('../windows/windows-process-table', () => ({
  readWindowsProcessTable: async () => winTestHost.rows,
  readWindowsProcessTableFresh: async () => winTestHost.rows
}))

describe('parseNetstatListeningOutput', () => {
  it('finds IPv4 and IPv6 listeners in localized netstat -ano output', () => {
    const output = [
      '',
      'Aktive Verbindungen',
      '',
      '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
      '  TCP    0.0.0.0:135            0.0.0.0:0              ABHÖREN          1100',
      '  TCP    127.0.0.1:45064        0.0.0.0:0              ABHÖREN          2712',
      '  TCP    127.0.0.1:45064        127.0.0.1:50123        HERGESTELLT      2712',
      '  TCP    127.0.0.1:50123        127.0.0.1:45064        HERGESTELLT      3300',
      '  TCP    192.168.1.5:50200      20.42.65.92:443        WARTEND          0',
      '  TCP    [::]:135               [::]:0                 ABHÖREN          1100',
      '  TCP    [::1]:45066            [::]:0                 ABHÖREN          2712',
      '  TCP    [::1]:45066            [::1]:50124            SCHLIESSEN_WARTEN 2712',
      '  UDP    0.0.0.0:5353           *:*                                    4400',
      '  UDP    127.0.0.1:49664        127.0.0.1:49664                        4500',
      '  UDP    [::]:5353              *:*                                    4400',
      ''
    ].join('\r\n')

    expect(parseNetstatListeningOutput(output)).toEqual([
      { host: '0.0.0.0', port: 135, pid: 1100 },
      { host: '127.0.0.1', port: 45064, pid: 2712 },
      { host: '::1', port: 45066, pid: 2712 }
    ])
  })
})

describe('scanPlatformListeningPorts on Windows with ancestor terminal PTYs', () => {
  const realPlatform = process.platform
  const registeredPtyIds: string[] = []

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
    winTestHost.netstatOutput = ''
    winTestHost.rows = []
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
    for (const ptyId of registeredPtyIds.splice(0)) {
      unregisterPty(ptyId)
    }
  })

  it('attributes relative-command dev servers via their workspace PTY ancestor but not recycled PIDs or container backends', async () => {
    registeredPtyIds.push('pty-win-1', 'pty-win-recycled', 'pty-win-ended')
    registerPty({
      ptyId: 'pty-win-1',
      worktreeId: 'repo1::D:\\work\\app',
      sessionId: 'pty-win-1',
      paneKey: null,
      pid: 4000
    })
    registerPty({
      ptyId: 'pty-win-recycled',
      worktreeId: 'repo2::D:\\work\\other',
      sessionId: 'pty-win-recycled',
      paneKey: null,
      pid: 8000
    })
    registerPty({
      ptyId: 'pty-win-ended',
      worktreeId: 'repo2::D:\\work\\other',
      sessionId: 'pty-win-ended',
      paneKey: null,
      pid: 9000
    })

    winTestHost.netstatOutput = [
      '  TCP    127.0.0.1:43112        0.0.0.0:0              LISTENING       20396',
      '  TCP    127.0.0.1:43113        0.0.0.0:0              LISTENING       20400',
      '  TCP    127.0.0.1:43114        0.0.0.0:0              LISTENING       20404',
      '  TCP    127.0.0.1:43115        0.0.0.0:0              LISTENING       20408'
    ].join('\r\n')
    winTestHost.rows = [
      {
        pid: 4000,
        ppid: 1000,
        name: 'powershell.exe',
        command: 'powershell.exe -NoLogo',
        creationTimeMs: 1000
      },
      {
        pid: 15000,
        ppid: 4000,
        name: 'cmd.exe',
        command: 'cmd.exe /c npm run dev',
        creationTimeMs: 1100
      },
      {
        pid: 20396,
        ppid: 15000,
        name: 'node.exe',
        command: '"C:\\Program Files\\nodejs\\node.exe" srv.js',
        creationTimeMs: 1200
      },
      // Child creationTimeMs precedes recycled parent 8000, so the ppid link must not cross to pty-win-recycled.
      {
        pid: 8000,
        ppid: 1000,
        name: 'powershell.exe',
        command: 'powershell.exe',
        creationTimeMs: 5000
      },
      {
        pid: 20400,
        ppid: 8000,
        name: 'python.exe',
        command: 'python -m http.server 43113',
        creationTimeMs: 3000
      },
      // Created after pty-win-ended registered PID 9000, so this is another process.
      {
        pid: 9000,
        ppid: 1000,
        name: 'services.exe',
        command: 'services.exe',
        creationTimeMs: 20_000
      },
      {
        pid: 20404,
        ppid: 9000,
        name: 'node.exe',
        command: 'node other.js',
        creationTimeMs: 21_000
      },
      {
        pid: 20408,
        ppid: 4000,
        name: 'com.docker.backend.exe',
        command: 'com.docker.backend.exe',
        creationTimeMs: 1300
      }
    ]

    const scan = await scanPlatformListeningPorts({ requireMetadata: true })
    const probes = normalizeWorkspacePortProbes([
      { id: 'repo1::D:/work/app', repoId: 'repo1', displayName: 'app', path: 'D:/work/app' },
      { id: 'repo2::D:/work/other', repoId: 'repo2', displayName: 'other', path: 'D:/work/other' }
    ])
    const attributed = attributePortsToWorkspaces(scan.ports, probes)

    expect(attributed).toEqual([
      expect.objectContaining({
        port: expect.objectContaining({ port: 43112, pid: 20396 }),
        owner: expect.objectContaining({ worktreeId: 'repo1::D:/work/app', confidence: 'command' })
      }),
      expect.objectContaining({
        port: expect.objectContaining({ port: 43113, pid: 20400 }),
        owner: undefined
      }),
      expect.objectContaining({
        port: expect.objectContaining({ port: 43114, pid: 20404 }),
        owner: undefined
      }),
      expect.objectContaining({
        port: expect.objectContaining({
          port: 43115,
          pid: 20408,
          terminalWorktreeId: 'repo1::D:\\work\\app'
        }),
        owner: undefined
      })
    ])
  })

  it('claims no ancestor link without start times, as from the CIM process-table fallback', async () => {
    registeredPtyIds.push('pty-win-cim')
    registerPty({
      ptyId: 'pty-win-cim',
      worktreeId: 'repo1::D:\\work\\app',
      sessionId: 'pty-win-cim',
      paneKey: null,
      pid: 4000
    })
    winTestHost.netstatOutput =
      '  TCP    127.0.0.1:43112        0.0.0.0:0              LISTENING       20396'
    winTestHost.rows = [
      { pid: 4000, ppid: 1000, name: 'powershell.exe', command: 'powershell.exe' },
      { pid: 20396, ppid: 4000, name: 'node.exe', command: 'node srv.js' }
    ]

    const scan = await scanPlatformListeningPorts({ requireMetadata: true })

    expect(scan.ports[0].terminalWorktreeId).toBeUndefined()
  })
})
