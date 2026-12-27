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
import { type OrcadProbeMode, crossNsNodeSocketProbe } from './orcad-cross-ns-probe'
import {
  runOwnerProbeCommand,
  setAsideLeftoversShellFunctions
} from './orcad-loopback-owner-gone-script'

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

  it('names a server that is still running', async () => {
    const orcad = '/home/u/.orca-remote/orcad-1/orcad\0--json\0--bind\x00127.0.0.1\0'
    expect(await setAside(heldBy(orcad))).toBe('HELD:S:60')
  })

  it("never offers a user's own program for killing", async () => {
    expect(await setAside(heldBy('node\0/home/u/orca/dev-server.js\0'))).toBe('HELD:P:6800:here')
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
