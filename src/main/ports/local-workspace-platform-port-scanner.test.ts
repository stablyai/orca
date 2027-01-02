import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerPty, unregisterPty } from '../memory/pty-registry'
import type { WorkspacePort } from '#shared/workspace/ports/workspace-ports'
import { AdvertisedUrlWatcher } from './advertised-url-watcher'
import {
  attributePortsToWorkspaces,
  enrichPort,
  normalizeWorkspacePortProbes,
  reconcileAdvertisedUrls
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

const darwinTestHost = vi.hoisted(
  (): {
    psRows: { pid: number; ppid: number; lstart: string; startedAtMs?: number; command?: string }[]
    listeners: { port: number; pid: number; cwd: string }[]
  } => ({ psRows: [], listeners: [] })
)

vi.mock('./port-scan-command-client', () => ({
  runPortScanCommand: async (command: string, args: string[]) => {
    if (process.platform !== 'darwin') {
      return { stdout: winTestHost.netstatOutput, spawnMs: 5 }
    }
    if (command === '/usr/sbin/lsof' && args.includes('-iTCP')) {
      const rows = darwinTestHost.listeners
        .map(({ port, pid }) => `p${pid}\ncnode\nf10\ndsock-${pid}-${port}\nn127.0.0.1:${port}`)
        .join('\n')
      return { stdout: rows ? `${rows}\n` : '', spawnMs: 5 }
    }
    if (command === '/usr/sbin/lsof') {
      return {
        stdout: darwinTestHost.listeners.map(({ pid, cwd }) => `p${pid}\nn${cwd}\n`).join(''),
        spawnMs: 5
      }
    }
    if (command === '/bin/ps' && args[0] === '-p') {
      const pids = args[1].split(',').map(Number)
      return {
        stdout: darwinTestHost.psRows
          .filter(({ pid }) => pids.includes(pid))
          .map(({ pid, lstart, command }) => ` ${pid} ${lstart} ${command ?? 'node server.js'}\n`)
          .join(''),
        spawnMs: 5
      }
    }
    return { stdout: '', spawnMs: 5 }
  }
}))

vi.mock('#shared/process-observation/tables/cheap-process-table-snapshot-reader', () => ({
  getCheapProcessTableSnapshot: async () =>
    darwinTestHost.psRows.map(({ pid, ppid, lstart, startedAtMs }) => ({
      startedAtMs,
      pid,
      ppid,
      pgid: pid,
      tpgid: pid,
      stat: 'S',
      startTime: lstart
    }))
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

  it('keeps terminalWorktreeId fallback to an outer workspace PTY past a null-worktree inner PTY', async () => {
    registeredPtyIds.push('pty-win-outer', 'pty-win-inner-null')
    registerPty({
      ptyId: 'pty-win-outer',
      worktreeId: 'repo1::D:\\work\\app',
      sessionId: 'pty-win-outer',
      paneKey: null,
      pid: 4000
    })
    registerPty({
      ptyId: 'pty-win-inner-null',
      worktreeId: null,
      sessionId: 'pty-win-inner-null',
      paneKey: null,
      pid: 4100
    })
    winTestHost.netstatOutput =
      '  TCP    127.0.0.1:43112        0.0.0.0:0              LISTENING       20396'
    winTestHost.rows = [
      {
        pid: 4000,
        ppid: 1000,
        name: 'powershell.exe',
        command: 'powershell.exe',
        creationTimeMs: 1000
      },
      {
        pid: 4100,
        ppid: 4000,
        name: 'powershell.exe',
        command: 'powershell.exe',
        creationTimeMs: 1050
      },
      { pid: 20396, ppid: 4100, name: 'node.exe', command: 'node srv.js', creationTimeMs: 1200 }
    ]

    const scan = await scanPlatformListeningPorts({ requireMetadata: true })
    expect(scan.ports[0].terminalWorktreeId).toBe('repo1::D:\\work\\app')
    expect(scan.ports[0].terminalPtyId).toBe('pty-win-inner-null')
  })
})

describe('same-terminal dev-server restarts keep PTY-owned reprinted URLs (macOS)', () => {
  const realPlatform = process.platform
  const worktreeId = 'wt-ports'
  const worktreePath = '/tmp/orca-ports-app'
  const t0 = Date.now() - 600_000
  const lstart = (offsetSec: number) => new Date(t0 + offsetSec * 1000).toISOString()
  const registeredPtyIds: string[] = []
  let watcher: AdvertisedUrlWatcher

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    for (const [ptyId, pid] of [
      ['pty-a', 4000],
      ['pty-b', 8000]
    ] as const) {
      registerPty({
        ptyId,
        worktreeId,
        sessionId: ptyId,
        paneKey: null,
        pid
      })
      registeredPtyIds.push(ptyId)
    }
    watcher = new AdvertisedUrlWatcher({ now: () => t0 + 120_000 })
    watcher.bindPty('pty-a', worktreeId)
    watcher.bindPty('pty-b', worktreeId)
    darwinTestHost.psRows = [
      { pid: 4000, ppid: 1, lstart: lstart(0) },
      { pid: 8000, ppid: 1, lstart: lstart(0) }
    ]
    darwinTestHost.listeners = []
  })

  afterEach(() => {
    watcher.clear()
    for (const ptyId of registeredPtyIds.splice(0)) {
      unregisterPty(ptyId)
    }
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  })

  function setListener(
    port: number,
    pid: number,
    extraRows: { pid: number; ppid: number; lstart: string; startedAtMs?: number }[]
  ) {
    darwinTestHost.psRows = [
      { pid: 4000, ppid: 1, lstart: lstart(0) },
      { pid: 8000, ppid: 1, lstart: lstart(0) },
      ...extraRows
    ]
    darwinTestHost.listeners = [{ port, pid, cwd: worktreePath }]
  }

  function advertisedOrigin(row: WorkspacePort): string | null {
    return row.kind === 'workspace' ? (row.advertisedUrl ?? null) : null
  }

  async function scanRows(port: number) {
    return (await runLocalScan()).filter((row) => row.port === port)
  }

  async function runLocalScan() {
    const scan = await scanPlatformListeningPorts({ requireMetadata: true })
    const probes = normalizeWorkspacePortProbes([
      { id: worktreeId, repoId: 'repo', displayName: 'app', path: worktreePath }
    ])
    const attributed = attributePortsToWorkspaces(scan.ports, probes)
    reconcileAdvertisedUrls(attributed, probes, watcher)
    return attributed.map((p) => enrichPort(p, watcher, 'live'))
  }

  it('ignores URLs in a terminal title spanning the buffer boundary', async () => {
    watcher.ingest('pty-a', `${'x'.repeat(4090)}\x1b]0;`, t0 + 10_000)
    watcher.ingest('pty-a', '\nhttps://localhost:3000\x07\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual([null])

    // The first bell ends the title even though it falls outside the retained suffix.
    watcher.ingest('pty-a', '\x1b]0;title', t0 + 11_000)
    watcher.ingest(
      'pty-a',
      `\n\x07${'x'.repeat(4096)}\nhttps://localhost:3000\n\x07\n`,
      t0 + 11_000
    )
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual(['https://localhost:3000'])
  })

  it('keeps a split origin when a large PTY chunk finishes its line', async () => {
    watcher.ingest('pty-a', 'Local: https://localhost:', t0 + 10_000)
    watcher.ingest('pty-a', `3000\n${'x'.repeat(4096)}`, t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual(['https://localhost:3000'])
  })

  it('recognizes an advertised URL followed by CJK punctuation', async () => {
    watcher.ingest('pty-a', '服务已启动：http://localhost:3000。\n')
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual(['http://localhost:3000'])
  })

  it.each(['first', 'last', 'after a scan'])(
    'uses the server URL when a second terminal prints %s',
    async (order) => {
      const mention = () => watcher.ingest('pty-b', 'API_URL=https://api:3000\n')
      setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
      if (order === 'first') {
        mention()
      }
      watcher.ingest('pty-a', 'Local: http://localhost:3000\n')
      if (order === 'after a scan') {
        await scanRows(3000)
      }
      if (order !== 'first') {
        mention()
      }
      expect((await scanRows(3000)).map(advertisedOrigin)).toEqual(['http://localhost:3000'])
    }
  )

  it.each(['no previous scan', 'a previous scan of another port'])(
    'rejects a stale URL on a silent restart after a partial scan with %s',
    async (prior) => {
      if (prior === 'a previous scan of another port') {
        watcher.reconcileWorkspaces(new Map([[worktreeId, [{ port: 4000, pid: 4001 }]]]))
      }
      watcher.ingest('pty-a', 'Local: http://localhost:3000\n', t0 + 10_000)
      // Incomplete workspace resolution still enriches live rows without reconciling a snapshot.
      watcher.lookup(worktreeId, 3000, 5001, { terminalPtyId: 'pty-a', creationTimeMs: t0 + 9_000 })
      watcher.ingest('pty-b', 'API_URL=https://api:3000\n', t0 + 20_000)

      setListener(3000, 8001, [{ pid: 8001, ppid: 8000, lstart: lstart(30) }])
      expect((await scanRows(3000)).map(advertisedOrigin)).toEqual([null])
    }
  )

  it('rejects a stale URL its own terminal printed before a partial scan of another server', async () => {
    watcher.reconcileWorkspaces(new Map([[worktreeId, [{ port: 4000, pid: 4001 }]]]))
    watcher.ingest('pty-a', 'Local: https://old.test:3000\n', t0 + 10_000)
    watcher.ingest('pty-b', 'Local: http://stale.test:3000\n', t0 + 20_000)
    watcher.lookup(worktreeId, 3000, 5001, { terminalPtyId: 'pty-a', creationTimeMs: t0 + 9_000 })

    setListener(3000, 8001, [{ pid: 8001, ppid: 8000, lstart: lstart(30) }])
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual([null])
  })

  it('rejects a stale URL when IPv4 changes hands while IPv6 keeps listening', () => {
    const first = { port: 3000, host: '127.0.0.1', pid: 5001, terminalPtyId: 'pty-a' }
    const other = { port: 3000, host: '::1', pid: 6001, terminalPtyId: 'pty-c' }
    const next = { ...first, pid: 8001, terminalPtyId: 'pty-b', creationTimeMs: t0 + 30_000 }
    watcher.reconcileWorkspaces(new Map([[worktreeId, [first]]]))
    watcher.ingest('pty-b', 'API_URL=https://api:3000\n', t0 + 20_000)
    watcher.reconcileWorkspaces(new Map([[worktreeId, [first, other]]]))
    watcher.reconcileWorkspaces(new Map([[worktreeId, [next, other]]]))

    expect(watcher.lookup(worktreeId, 3000, next.pid, next)).toBeUndefined()
  })

  it('follows a new server whose banner arrived before the scan saw the new PID', async () => {
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    watcher.ingest('pty-a', 'Local: https://old.test:3000\n', t0 + 10_000)
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual(['https://old.test:3000'])

    watcher.ingest('pty-b', 'API_URL=https://api:3000\n', t0 + 20_000)
    setListener(3000, 8001, [{ pid: 8001, ppid: 8000, lstart: lstart(29) }])
    watcher.ingest('pty-a', 'API_URL=https://api:3000\n', t0 + 30_000)
    watcher.ingest(
      'pty-b',
      'Local: http://localhost:3000\nNetwork: http://192.168.1.20:3000\n',
      t0 + 31_000
    )
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual(['http://localhost:3000'])
  })

  it('keeps the custom host when a first listener starts between two banners', async () => {
    watcher.ingest('pty-a', 'Local: https://app.test:3000\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(11) }])
    watcher.ingest('pty-a', 'Local: http://localhost:3000\n', t0 + 12_000)
    expect((await scanRows(3000)).map(advertisedOrigin)).toEqual(['https://app.test:3000'])
  })

  it('keeps a reprinted HTTPS origin when the same PTY starts a new listener PID', async () => {
    watcher.ingest('pty-a', '- Local: https://localhost:3000\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    const before = await scanRows(3000)
    expect(before.map((r) => [advertisedOrigin(r), r.protocol])).toEqual([
      ['https://localhost:3000', 'https']
    ])

    // Same terminal reprints while last scan snapshot still lists the old PID.
    watcher.ingest('pty-a', '- Local: https://localhost:3000\n', t0 + 30_000)
    setListener(3000, 5002, [{ pid: 5002, ppid: 4000, lstart: lstart(29) }])
    const after = await scanRows(3000)
    expect(after.map((r) => [advertisedOrigin(r), r.protocol])).toEqual([
      ['https://localhost:3000', 'https']
    ])
  })

  it('gives a reprinted custom host one pre-bind absent scan, then evicts on a second absence', async () => {
    watcher.ingest('pty-a', 'Local: http://myapp.localhost:5173/\n', t0 + 10_000)
    setListener(5173, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    expect((await scanRows(5173)).map((r) => advertisedOrigin(r))).toEqual([
      'http://myapp.localhost:5173'
    ])

    watcher.ingest('pty-a', 'Local: http://myapp.localhost:5173/\n', t0 + 30_000)
    darwinTestHost.listeners = [] // Compiling before binding.
    expect(await runLocalScan()).toEqual([])
    setListener(5173, 5002, [{ pid: 5002, ppid: 4000, lstart: lstart(29) }])
    expect((await scanRows(5173)).map((r) => advertisedOrigin(r))).toEqual([
      'http://myapp.localhost:5173'
    ])

    // Another reprint followed by two consecutive absences must evict.
    watcher.ingest('pty-a', 'Local: http://myapp.localhost:5173/\n', t0 + 60_000)
    darwinTestHost.listeners = []
    await runLocalScan()
    await runLocalScan()
    expect(
      watcher.lookup(worktreeId, 5173, 5002, {
        terminalPtyId: 'pty-a',
        creationTimeMs: t0 + 29_000
      })
    ).toBeUndefined()
  })

  it('drops a reprinted origin immediately when another PTY silent listener takes the port', async () => {
    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    await scanRows(3000)

    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 30_000)
    // Different terminal's process tree takes port 3000 without printing a URL.
    setListener(3000, 8001, [{ pid: 8001, ppid: 8000, lstart: lstart(31) }])
    const rows = await scanRows(3000)
    expect(rows.map((r) => [advertisedOrigin(r), r.protocol])).toEqual([[null, 'http']])
  })

  it('drops a reprinted origin when a silent server started later in the same PTY takes the port', async () => {
    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    await scanRows(3000)

    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 30_000)
    // The new server's own lower-ranked banner must not count as another reprint.
    watcher.ingest('pty-a', 'Local: http://localhost:3000\n', t0 + 40_000)
    setListener(3000, 5002, [{ pid: 5002, ppid: 4000, lstart: lstart(35) }])
    const rows = await scanRows(3000)
    expect(rows.map((r) => [advertisedOrigin(r), r.protocol])).toEqual([[null, 'http']])
  })

  it.each([
    { startedAtMs: t0 + 30_200, origin: 'https://app.local:3000' },
    { startedAtMs: t0 + 30_800, origin: null }
  ])('tells apart servers started within the second of the reprint', async (server) => {
    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    await scanRows(3000)

    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 30_500)
    const { startedAtMs, origin } = server
    setListener(3000, 5002, [{ pid: 5002, ppid: 4000, lstart: lstart(30), startedAtMs }])
    expect((await scanRows(3000)).map((r) => advertisedOrigin(r))).toEqual([origin])
  })

  it('drops a reprinted origin when the new listener has no known start time', () => {
    const scan = (pid: number) => {
      const listener = { port: 3000, pid, terminalPtyId: 'pty-a' }
      watcher.reconcileWorkspaces(new Map([[worktreeId, [listener]]]))
      return watcher.lookup(worktreeId, 3000, pid, listener)?.origin
    }
    watcher.ingest('pty-a', 'Local: https://localhost:3000\n', t0 + 10_000)
    expect(scan(5001)).toBe('https://localhost:3000')

    watcher.ingest('pty-a', 'GET https://localhost:3000/\n', t0 + 30_000)
    watcher.ingest('pty-a', 'Local: http://localhost:3000\n', t0 + 40_000)
    expect(scan(5002)).toBeUndefined()
    watcher.ingest('pty-a', 'Local: http://localhost:3000\n', t0 + 50_000)
    expect(scan(5002)).toBe('http://localhost:3000')
  })

  describe('when scans name no terminal', () => {
    const reconcile = (pid: number) =>
      watcher.reconcileWorkspaces(new Map([[worktreeId, [{ port: 3000, pid }]]]))
    const lookup = (pid: number) => watcher.lookup(worktreeId, 3000, pid, { pid })?.origin

    it('keeps the banner of a restarted server through a partial scan', () => {
      reconcile(5001)
      watcher.ingest('pty-a', 'Local: https://localhost:3000\n', t0 + 10_000)
      expect(lookup(5002)).toBe('https://localhost:3000')
    })

    it('keeps the reprinted banner when the server from a partial scan restarts', () => {
      watcher.ingest('pty-a', 'Local: https://app.test:3000\n', t0 + 10_000)
      expect(lookup(5001)).toBe('https://app.test:3000')
      watcher.ingest('pty-a', 'Local: https://app.test:3000\n', t0 + 20_000)
      reconcile(5002)
      expect(lookup(5002)).toBe('https://app.test:3000')
    })

    it.each(['before', 'after'])(
      'ends a mention printed %s a partial scan when its server restarts',
      (order) => {
        const mention = () =>
          watcher.ingest('pty-b', 'API_URL=http://localhost:3000\n', t0 + 10_000)
        if (order === 'before') {
          mention()
        }
        watcher.ingest('pty-a', 'Local: https://localhost:3000\n', t0 + 10_000)
        expect(lookup(5001)).toBe('https://localhost:3000')
        if (order === 'after') {
          mention()
        }
        reconcile(5002)
        expect(lookup(5002)).toBeUndefined()
      }
    )
  })

  it('re-pins an SSH reprint to the new listener after a scan without a PID', () => {
    const remoteWorktree = 'wt-remote'
    const banner = 'Local: https://app.local:3000\n'
    watcher.bindPty('pty-ssh', remoteWorktree, 'ssh-target')
    watcher.ingest('pty-ssh', banner, t0 + 10_000)
    watcher.reconcileScan([remoteWorktree], [{ port: 3000, pid: 5001 }])
    watcher.lookupBest([remoteWorktree], 3000, 5001)
    watcher.ingest('pty-ssh', banner, t0 + 20_000)
    watcher.reconcileScan([remoteWorktree], [{ port: 3000 }])
    watcher.ingest('pty-ssh', banner, t0 + 30_000)
    watcher.reconcileScan([remoteWorktree], [{ port: 3000, pid: 5002 }])
    expect(watcher.lookupBest([remoteWorktree], 3000, 5002)?.origin).toBe('https://app.local:3000')
  })

  it('drops a pending reprint when another PTY binds after the one absent grace scan', async () => {
    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    await scanRows(3000)

    watcher.ingest('pty-a', 'Local: https://app.local:3000\n', t0 + 30_000)
    darwinTestHost.listeners = []
    await runLocalScan() // One absent grace consumed; must still pin only to pty-a.
    setListener(3000, 8001, [{ pid: 8001, ppid: 8000, lstart: lstart(32) }])
    const rows = await scanRows(3000)
    expect(rows.map((r) => [advertisedOrigin(r), r.protocol])).toEqual([[null, 'http']])
  })

  it('shows the new banner when the same PTY restarts on http after an empty scan', async () => {
    watcher.ingest('pty-a', 'Local: https://localhost:3000\n', t0 + 10_000)
    setListener(3000, 5001, [{ pid: 5001, ppid: 4000, lstart: lstart(9) }])
    await scanRows(3000)

    watcher.ingest('pty-a', 'Local: https://localhost:3000\n', t0 + 30_000)
    darwinTestHost.listeners = []
    await runLocalScan()
    watcher.ingest('pty-a', 'Local: http://localhost:3000\n', t0 + 40_000)
    setListener(3000, 5002, [{ pid: 5002, ppid: 4000, lstart: lstart(41) }])
    const rows = await scanRows(3000)
    expect(rows.map((r) => [advertisedOrigin(r), r.protocol])).toEqual([
      ['http://localhost:3000', 'http']
    ])
  })

  it('compacts oversized macOS Java classpaths while keeping mid-command workspaces', async () => {
    const cp = Array.from(
      { length: 1200 },
      (_, i) => `/Users/dev/.m2/repository/com/example/lib-${i}/lib-${i}.jar`
    ).join(':')
    darwinTestHost.psRows = [
      {
        pid: 6001,
        ppid: 1,
        lstart: lstart(5),
        command: `/usr/bin/java -cp ${cp} --dir=${worktreePath} -Dextra=${cp} App`
      }
    ]
    darwinTestHost.listeners = [
      { port: 8080, pid: 6001, cwd: '/outside' },
      { port: 8081, pid: 6001, cwd: '/outside' }
    ]
    const scan = await scanPlatformListeningPorts({ requireMetadata: true })
    expect(scan.ports).toHaveLength(2)
    expect(scan.ports[0].commandLine?.length).toBeLessThan(1_024)
    const probes = normalizeWorkspacePortProbes([
      { id: worktreeId, repoId: 'repo', displayName: 'app', path: worktreePath }
    ])
    const attributed = attributePortsToWorkspaces(scan.ports, probes)
    expect(attributed.map((row) => row.owner?.worktreeId)).toEqual([worktreeId, worktreeId])
  })
})
