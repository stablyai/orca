// Mirrored WSL networking can drop a connect to a closed loopback port (#80537): the guard's probe
// then needs the kernel's own tables, and any doubt must stay UNKNOWN or two servers share data.
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import * as nodeFs from 'node:fs'
import * as net from 'node:net'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  type OrcadProbeMode,
  crossNsNodeSocketProbe,
  posixCrossNamespaceDeadProbeCommand
} from './orcad-cross-ns-probe'
import {
  portStillFreeShellFunction,
  runOwnerProbeCommand,
  setAsideLeftoversShellFunctions
} from './orcad-loopback-owner-gone-script'
import { orcadLaunchCommand, type OrcadLaunchDetach } from './orcad-remote-launch'

const HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid\n'
const row = (local: string, state: string): string =>
  `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 1 1\n`
// The probe's own connect, still waiting for an answer.
const OWN_CONNECT =
  '   9: 0100007F:C350 0100007F:1A90 02 00000001:00000000 01:00000000 00000000  1000        0 1 1\n'
const V6_ANY = '0'.repeat(32)
// ::ffff:127.0.0.1 as the kernel prints it.
const V6_MAPPED = '0000000000000000FFFF00000100007F'

const META = '/home/u/.orca/orca-runtime.json'
const LOCK = '/home/u/.orca/orcad.lock'
const READINESS = '/home/u/.orca-remote/orcad-1/.orcad-readiness'
const leftoverMetadata = JSON.stringify({
  pid: 4242,
  transports: [
    { kind: 'unix', endpoint: '/home/u/.orca/gone.sock' },
    // 6800 is 0x1A90.
    { kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }
  ]
})

type Host = {
  files: Record<string, string>
  links: Record<string, string>
  uids: Record<string, number>
  otherDisk: string[]
  env: Record<string, string>
  connects: boolean
  resets?: 'before connect' | 'after connect'
}

function errno(code: string): Error {
  return Object.assign(new Error(code), { code })
}

/** A mirrored-mode distro whose last server is gone, leaving only its metadata. */
function stoppedServer(): Host {
  return {
    files: {
      [META]: leftoverMetadata,
      '/proc/self/status': 'Name:\tnode\nNSpid:\t77\n',
      '/proc/net/tcp': `${HEADER}${row('0100007F:1A91', '0A')}${row('0100007F:1A90', '06')}${OWN_CONNECT}`,
      '/proc/net/tcp6': HEADER,
      '/proc/1/cmdline': '/sbin/init',
      '/proc/50/cmdline': '/home/u/.orca-remote/orcad-1/orcad\0terminal-daemon'
    },
    links: { '/proc/self/ns/net': 'net:[1]', '/proc/50/ns/net': 'net:[1]' },
    uids: { '/proc/1': 0, '/proc/50': 1000 },
    otherDisk: [],
    env: { WSL_DISTRO_NAME: 'Ubuntu' },
    connects: false
  }
}

async function probe(host: Host, mode: OrcadProbeMode = 'wsl'): Promise<string> {
  const known = (file: string): boolean =>
    Object.keys(host.files).some((name) => name === file || name.startsWith(`${file}/`))
  const read = (table: Record<string, string>, file: string): string => {
    if (table[file] === undefined) {
      throw errno(known(file) ? 'EACCES' : 'ENOENT')
    }
    return table[file]
  }
  const fs = {
    existsSync: known,
    readFileSync: (file: string) => read(host.files, file),
    readlinkSync: (file: string) => read(host.links, file),
    readdirSync: (dir: string) => {
      if (dir === '/proc') {
        return ['self', 'net', ...Object.keys(host.uids).map((entry) => entry.slice(6))]
      }
      const open = Object.keys(host.links).filter((link) => link.startsWith(`${dir}/`))
      if (open.length === 0) {
        throw errno('EACCES')
      }
      return open.map((link) => link.slice(dir.length + 1))
    },
    statSync: (file: string) => {
      if (file !== '/' && !known(file)) {
        throw errno('ENOENT')
      }
      return {
        size: host.files[file]?.length ?? 0,
        dev: host.otherDisk.includes(file) ? 2 : 1,
        uid: host.uids[file]
      }
    }
  }
  const createConnection = (target: unknown): EventEmitter => {
    const socket = Object.assign(new EventEmitter(), {
      setTimeout: () => {},
      destroy: () => {},
      write: () => {}
    })
    if (typeof target === 'string') {
      queueMicrotask(() => socket.emit('error', errno('ENOENT')))
    } else if (host.resets) {
      queueMicrotask(() => {
        if (host.resets === 'after connect') {
          socket.emit('connect')
        }
        socket.emit('error', errno('ECONNRESET'))
      })
    } else if (host.connects) {
      queueMicrotask(() => socket.emit('connect'))
    }
    return socket
  }
  const createServer = (): unknown => ({
    on: () => {},
    address: () => ({ port: 50_001 }),
    listen: (_port: number, _address: string, listening: () => void) => {
      if (host.files['/proc/net/tcp'] !== undefined) {
        // 50001 is 0xC351.
        host.files['/proc/net/tcp'] += row('0100007F:C351', '0A')
      }
      queueMicrotask(listening)
    }
  })
  const answers: string[] = []
  const modules: Record<string, unknown> = {
    'node:fs': fs,
    'node:net': { ...net, createConnection, createServer },
    'node:path': path.posix
  }
  runInNewContext(crossNsNodeSocketProbe(mode), {
    require: (name: string) => modules[name],
    process: {
      argv: [META, LOCK, READINESS],
      env: host.env,
      getuid: () => 1000,
      exit: () => {},
      kill: () => true
    },
    console: { log: (answer: string) => answers.push(answer) },
    Buffer,
    URL,
    setTimeout,
    clearTimeout
  })
  await vi.advanceTimersByTimeAsync(1000)
  return answers[0] ?? 'no answer'
}

describe('a dropped loopback connect to an earlier server', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('counts as refused once nothing holds the port', async () => {
    expect(await probe(stoppedServer())).toBe('REFUSED@1A90')
  })

  it('is clean when only the readiness file is left', async () => {
    const host = stoppedServer()
    delete host.files[META]
    host.files['/home/u/.orca/devices.json'] = '{}'
    host.files[READINESS] = '{"type":"orca_server_ready","boundEndpoint":"ws://127.0.0.1:6800"}\n'
    expect(await probe(host)).toBe('CLEAN@1A90')
  })

  it('still sends an orcad.lock to the holder check', async () => {
    const host = stoppedServer()
    host.files[LOCK] = '{}'
    expect(await probe(host)).toBe('MISSING_SOCK@1A90')
  })

  it('accepts a host with IPv6 off', async () => {
    const host = stoppedServer()
    delete host.files['/proc/net/tcp6']
    expect(await probe(host)).toBe('REFUSED@1A90')
  })

  it('stays unknown on an SSH host, even one inside WSL', async () => {
    expect(await probe(stoppedServer(), 'ssh')).toBe('UNKNOWN')
  })

  const doubts: [string, (host: Host) => void][] = [
    [
      'a listener on 0.0.0.0',
      (host) => (host.files['/proc/net/tcp'] += row('00000000:1A90', '0A'))
    ],
    [
      'a listener on ::',
      (host) => (host.files['/proc/net/tcp6'] = HEADER + row(`${V6_ANY}:1A90`, '0A'))
    ],
    [
      'a listener on an IPv4-mapped address',
      (host) => (host.files['/proc/net/tcp6'] = HEADER + row(`${V6_MAPPED}:1A90`, '0A'))
    ],
    [
      'an open connection without a listener',
      (host) => (host.files['/proc/net/tcp'] += row('0100007F:1A90', '01'))
    ],
    ['a row it cannot parse', (host) => (host.files['/proc/net/tcp'] += '   0: 0100007F\n')],
    ['tables without its own pending connect', (host) => (host.files['/proc/net/tcp'] = HEADER)],
    ['an empty table', (host) => (host.files['/proc/net/tcp'] = '')],
    ['no IPv4 table', (host) => delete host.files['/proc/net/tcp']],
    [
      'an Orca process in another network namespace',
      (host) => (host.links['/proc/50/ns/net'] = 'net:[2]')
    ],
    [
      'an Orca process whose network namespace is unreadable',
      (host) => delete host.links['/proc/50/ns/net']
    ],
    ['hidden processes', (host) => delete host.uids['/proc/1']],
    [
      'a nested PID namespace',
      (host) => (host.files['/proc/self/status'] = 'Name:\tnode\nNSpid:\t77\t5\n')
    ],
    ['a data folder on another disk', (host) => host.otherDisk.push('/home/u/.orca')],
    ['a host that is not WSL', (host) => (host.env = {})],
    ['a server that accepts and never answers', (host) => (host.connects = true)]
  ]
  it.each(doubts)('stays unknown with %s', async (_label, change) => {
    const host = stoppedServer()
    change(host)
    expect(await probe(host)).toBe('UNKNOWN')
  })
})

describe('setting aside the files of an earlier server', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const setAside = (host: Host): Promise<string> => probe(host, 'wsl-set-aside')
  const listener = row('0100007F:1A90', '0A').replace(' 1 1\n', ' 4711 1\n')
  const heldBy = (args: string): Host => {
    const host = stoppedServer()
    host.connects = true
    host.files['/proc/net/tcp'] = HEADER + listener + OWN_CONNECT
    host.files['/proc/60/cmdline'] = args
    host.uids['/proc/60'] = 1000
    host.links['/proc/50/fd/0'] = '/dev/null'
    host.links['/proc/60/fd/9'] = 'socket:[4711]'
    return host
  }

  it('needs no more than the ordinary proof for a dropped connect', async () => {
    expect(await setAside(stoppedServer())).toBe('REFUSED@1A90')
  })

  it('accepts a connect nothing in WSL holds, such as one a Windows program took', async () => {
    const host = stoppedServer()
    host.connects = true
    host.files['/proc/net/tcp'] = HEADER + OWN_CONNECT.replace(' 02 ', ' 01 ')
    expect(await setAside(host)).toBe('REFUSED@1A90')
  })

  it.each(['before connect', 'after connect'] as const)(
    'accepts a connect reset %s when nothing in WSL holds the port',
    async (resets) => {
      const host = { ...stoppedServer(), resets }
      host.files['/proc/net/tcp'] = HEADER
      expect(await setAside(host)).toBe('REFUSED@1A90')
    }
  )

  it('names a server that is still running', async () => {
    const orcad = '/home/u/.orca-remote/orcad-1/orcad\0--json\0--bind\x00127.0.0.1\0'
    expect(await setAside(heldBy(orcad))).toBe('HELD:S:60')
  })

  it("never offers a user's own program for killing", async () => {
    expect(await setAside(heldBy('node\0/home/u/orca/dev-server.js\0'))).toBe('HELD:P:6800:here')
  })

  it('blames another distro only when every process here could be read', async () => {
    const host = heldBy('node\0server.js\0')
    host.links['/proc/60/fd/9'] = 'socket:[1]'
    expect(await setAside(host)).toBe('HELD:P:6800:other')
    delete host.links['/proc/50/fd/0']
    expect(await setAside(host)).toBe('HELD:P:6800:either')
  })

  const refusals: [string, string, (host: Host) => void][] = [
    ['HELD:D:data', 'a data folder on another disk', (h) => h.otherDisk.push('/home/u/.orca')],
    ['HELD:X:network', 'an unreadable table', (h) => delete h.files['/proc/net/tcp']],
    ['HELD:X:network', 'no sign of its own connect', (h) => (h.files['/proc/net/tcp'] = HEADER)],
    ['HELD:X:processes', 'hidden processes', (h) => delete h.uids['/proc/1']],
    [
      'HELD:X:container',
      'Orca in another network namespace',
      (h) => (h.links['/proc/50/ns/net'] = 'net:[2]')
    ]
  ]
  it.each(refusals)('refuses with %s for %s', async (answer, _label, change) => {
    const host = stoppedServer()
    change(host)
    expect(await setAside(host)).toBe(answer)
  })
})

describe.skipIf(process.platform === 'win32')('moving the leftover files', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  const run = (between: string): { dir: string; stdout: string; status: number | null } => {
    const dir = nodeFs.mkdtempSync(path.join(tmpdir(), 'orcad-set-aside-'))
    dirs.push(dir)
    nodeFs.writeFileSync(path.join(dir, 'meta'), 'old endpoint')
    nodeFs.writeFileSync(path.join(dir, 'ready'), 'old readiness')
    nodeFs.writeFileSync(path.join(dir, 'meta.set-aside'), 'an earlier copy')
    const script =
      `cd '${dir}'; orcad_meta_file=meta; orcad_rfile=ready; orcad_inst_lock=lock; ` +
      'orcad_guard_abort() { echo "$1"; exit 1; }; orcad_ns_probe_fn() { echo REFUSED@1A90; }; ' +
      `${setAsideLeftoversShellFunctions()} ${runOwnerProbeCommand('answer', true)} ${between} orcad_set_aside`
    const { stdout, status } = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
    return { dir, stdout, status }
  }

  it('keeps one copy of each, replacing the previous one', () => {
    const { dir, status } = run('')
    expect(status).toBe(0)
    expect(nodeFs.readdirSync(dir).toSorted()).toEqual(['meta.set-aside', 'ready.set-aside'])
    expect(nodeFs.readFileSync(path.join(dir, 'meta.set-aside'), 'utf8')).toBe('old endpoint')
  })

  it('puts the first file back when the second cannot be moved', () => {
    const { dir, stdout, status } = run('command() { case "$3" in meta) return 1 ;; esac; "$@"; };')
    expect({ stdout, status }).toEqual({ stdout: 'HELD:X:move\n', status: 1 })
    expect(nodeFs.readFileSync(path.join(dir, 'meta'), 'utf8')).toBe('old endpoint')
    expect(nodeFs.readFileSync(path.join(dir, 'ready'), 'utf8')).toBe('old readiness')
  })

  it('moves nothing when a server started since the check', () => {
    const { dir, stdout, status } = run('echo starting > lock;')
    expect({ stdout, status }).toEqual({ stdout: 'HELD:X:changed\n', status: 1 })
    expect(nodeFs.readFileSync(path.join(dir, 'meta'), 'utf8')).toBe('old endpoint')
  })
})

describe.skipIf(process.platform === 'win32')("a compiled server's own answer", () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  it.each([
    ['UNKNOWN', 'REFUSED'],
    ['BUSY', 'BUSY']
  ])('%s leads to %s when the script says REFUSED', (compiled, answer) => {
    const dir = nodeFs.mkdtempSync(path.join(tmpdir(), 'orcad-aot-probe-'))
    dirs.push(dir)
    nodeFs.writeFileSync(path.join(dir, '.aot'), '1')
    nodeFs.writeFileSync(path.join(dir, 'orca-runtime.json'), '{}')
    const runtime = path.join(dir, 'orcad')
    nodeFs.writeFileSync(
      runtime,
      `#!/bin/sh\ncase "$2" in cross-ns-socket-probe) echo ${compiled};; run-script) echo REFUSED;; esac\n`,
      { mode: 0o755 }
    )
    const command = posixCrossNamespaceDeadProbeCommand(
      getRemoteHostPlatform('linux-x64'),
      dir,
      dir,
      '',
      { useSlotRuntimeFn: 'pick', mode: 'wsl' }
    )
    const { stdout } = spawnSync(
      '/bin/sh',
      ['-c', `pick() { orcad_runtime='${runtime}'; }; ${command}`],
      { encoding: 'utf8' }
    )
    expect(stdout).toBe(`${answer}\n`)
  })
})

describe.skipIf(process.platform === 'win32')('the port table read just before the spawn', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  it.each([
    [
      'allows other ports and TIME_WAIT',
      row('0100007F:1A91', '0A') + row('0100007F:1A90', '06'),
      0
    ],
    ['stops for a new listener', row('00000000:1A90', '0A'), 1],
    ['stops for an open connection', row('0100007F:1A90', '01'), 1]
  ])('%s', (_label, rows, status) => {
    const dir = nodeFs.mkdtempSync(path.join(tmpdir(), 'orcad-port-table-'))
    dirs.push(dir)
    nodeFs.writeFileSync(path.join(dir, 'tcp'), HEADER + rows)
    const script = `${portStillFreeShellFunction(dir)} orcad_dport=1A90; orcad_port_still_free`
    expect(spawnSync('/bin/sh', ['-c', script]).status).toBe(status)
  })
})

describe('the launch command around the check', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  const launch = (home: string, detach: OrcadLaunchDetach, setAsideLeftovers = false): string =>
    orcadLaunchCommand(
      getRemoteHostPlatform('linux-x64'),
      {
        remoteInstallDir: path.posix.join(home, 'slot'),
        nodePath: '/no/node',
        fullVersion: '0.1.0',
        userDataDir: path.posix.join(home, 'data'),
        bindHost: '127.0.0.1',
        port: 6800,
        activationRoot: path.posix.join(home, 'activation')
      },
      detach,
      [],
      { setAsideLeftovers }
    )

  it.skipIf(process.platform === 'win32').each([
    ['spawns while the port is still free', '', 'ORCAD_LAUNCH_SPAWNED', false, []],
    [
      'spawns nothing once a server has taken the port',
      row('0100007F:1A90', '0A'),
      'ORCAD_LAUNCH_BLOCKED_REASON=U:UNKNOWN',
      false,
      []
    ],
    [
      "sets files aside for the user's click only",
      '',
      'ORCAD_LAUNCH_SPAWNED',
      true,
      ['.orcad-readiness.set-aside']
    ]
  ])('%s', (_label, rows, answer, setAsideLeftovers, movedFiles) => {
    const home = nodeFs.mkdtempSync(path.join(tmpdir(), 'orcad-port-taken-'))
    dirs.push(home)
    for (const dir of ['slot', 'data', 'net', 'bin']) {
      nodeFs.mkdirSync(path.join(home, dir))
    }
    // Any leftover makes the guard ask the runtime below about the port.
    nodeFs.writeFileSync(path.join(home, 'slot', '.orcad-readiness'), 'leftover\n')
    nodeFs.writeFileSync(path.join(home, 'net', 'tcp'), HEADER + rows)
    // The check found the port free; the tables below are what the reread sees.
    nodeFs.writeFileSync(
      path.join(home, 'slot', 'orcad'),
      '#!/bin/sh\n[ "$1" != -e ] || echo CLEAN@1A90\n',
      { mode: 0o755 }
    )
    // macOS has no setsid.
    nodeFs.writeFileSync(path.join(home, 'bin', 'setsid'), '#!/bin/sh\nexec "$@"\n', {
      mode: 0o755
    })
    const command = launch(home, 'setsid', setAsideLeftovers).replaceAll(
      '/proc/net',
      path.join(home, 'net')
    )
    const { stdout, stderr } = spawnSync('/bin/sh', ['-c', command], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(home, 'bin')}:${process.env.PATH}` }
    })
    expect(`${stdout}${stderr}`).toContain(answer)
    const slotFiles = nodeFs.readdirSync(path.join(home, 'slot'))
    expect(slotFiles.filter((file) => file.endsWith('.set-aside'))).toEqual(movedFiles)
  })

  it('reads the port tables for a WSL launch, never for an SSH one', () => {
    expect(launch('/home/u', 'setsid')).toContain('/proc/net/tcp')
    expect(launch('/home/u', 'nohup')).not.toContain('/proc/net')
  })
})
