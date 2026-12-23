import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import {
  readWslAccountFacts,
  WSL_ACCOUNT_FACTS_COMMAND,
  wslAccountFactsCommand
} from './wsl-orcad-account-facts'
import {
  readWslHostFacts,
  refuseUnpairedHostAccount,
  WSL_HOST_FACTS_COMMAND
} from './wsl-orcad-held-context'
import { withWslHostLinuxUser } from './wsl-orcad-host-user'

// A managed orcad's argv as `ps -eo uid=,args=` prints it; it listens on 6800 or the next free port.
const ROOT_ORCAD =
  '    0 /root/.orca-remote/1.4.274/node /root/.orca-remote/1.4.274/orcad.js --json --bind 127.0.0.1 --port 6768'

function run(command: string): ReturnType<typeof readWslAccountFacts> {
  const [userLine = '', keyLine = '', peerLine = ''] = execFileSync('sh', ['-c', command], {
    encoding: 'utf8'
  }).split('\n')
  return readWslAccountFacts(userLine, keyLine, peerLine)
}

describe.skipIf(process.platform === 'win32')('WSL account facts probe', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  // The probe's own shell carries the orcad argv it scans for, under this account: never a peer.
  it('names this account and no other server', () => {
    const facts = run(WSL_ACCOUNT_FACTS_COMMAND)
    expect(facts?.account?.uid).toBe(String(process.getuid?.()))
    expect(facts?.otherServerAccount).toBeUndefined()
  })

  // The whole facts command, in the distro's usual sh (dash on Ubuntu): the account lines parse.
  it('keeps the facts output in the shape the parser accepts', () => {
    const shell = process.platform === 'darwin' ? '/bin/dash' : 'sh'
    const output = execFileSync(shell, ['-c', WSL_HOST_FACTS_COMMAND], { encoding: 'utf8' })
    expect(readWslHostFacts(output)?.account?.uid).toBe(String(process.getuid?.()))
  })

  it("names another account's managed orcad", () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wsl-facts-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'ps'), `${ROOT_ORCAD}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount?.uid).toBe('0')
  })

  // A server started with `su nobody -c "node …"` sits under its root su parent, whose argv carries the
  // same entry: the notice names the account the server runs as, not the parent's.
  it("names the server's own account, not its su parent's", () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wsl-facts-'))
    dirs.push(dir)
    const orcad = '/srv/.orca-remote/1.4.274/orcad.js --json --bind 127.0.0.1 --port 6768'
    const lines = [
      `    0 su nobody -s /bin/sh -c /srv/.orca-remote/1.4.274/node ${orcad}`,
      `    0 /usr/bin/su nobody -s /bin/sh -c /srv/.orca-remote/1.4.274/node ${orcad}`,
      `    0 sh -c /srv/.orca-remote/1.4.274/node ${orcad}`,
      `65534 /srv/.orca-remote/1.4.274/node --max-old-space-size=4096 ${orcad}`
    ]
    writeFileSync(join(dir, 'ps'), `${lines.join('\n')}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount?.uid).toBe('65534')
  })

  // A runtime under a home whose path has a space still names its owner; the wrapper still doesn't.
  it.each([
    ['sh', 'sh'],
    ['dash', process.platform === 'darwin' ? '/bin/dash' : 'dash']
  ])('names a server whose runtime path has a space (%s)', (_label, shell) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wsl-facts-'))
    dirs.push(dir)
    const home = '/home/dev box/.orca-remote'
    const orcad = `${home}/1.4.274/orcad.js --json --bind 127.0.0.1 --port 6768`
    const lines = [
      `    0 su nobody -s /bin/sh -c ${home}/bun-runtime ${orcad}`,
      `65534 ${home}/bun-runtime ${orcad}`
    ]
    writeFileSync(join(dir, 'ps'), `${lines.join('\n')}\n`)
    const command = wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` })
    const [userLine = '', keyLine = '', peerLine = ''] = execFileSync(shell, ['-c', command], {
      encoding: 'utf8'
    }).split('\n')
    expect(readWslAccountFacts(userLine, keyLine, peerLine)?.otherServerAccount?.uid).toBe('65534')
  })

  // The guard also accepts its own exact runtime path. A peer's runtime path is unknown here, so an
  // executable path directly before the entry stands in for it; a missing unknown name doesn't.
  it.each([
    ['an executable runtime path such as node-22', true],
    ['a missing path with an unknown name', false]
  ])('names a server run by %s: %s', (_label, executable) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wsl-facts-'))
    dirs.push(dir)
    const runtime = join(dir, 'runtime', 'node-22')
    if (executable) {
      mkdirSync(join(dir, 'runtime'))
      writeFileSync(runtime, '#!/bin/sh\n', { mode: 0o755 })
    }
    const orcad = `${dir}/1.4.274/orcad.js --json --bind 127.0.0.1 --port 6768`
    const lines = [
      `    0 su nobody -s /bin/sh -c ${runtime} ${orcad}`,
      `65534 ${runtime} --max-old-space-size=4096 ${orcad}`
    ]
    writeFileSync(join(dir, 'ps'), `${lines.join('\n')}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount?.uid).toBe(executable ? '65534' : undefined)
  })

  // The guard's own example: an executable runtime under a path with ' -- ' in it still counts,
  // while a wrapper's ' -' arguments (su, sh -c) still don't.
  it("names a server whose executable runtime path has ' -- ' in it", () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wsl-facts-'))
    dirs.push(dir)
    const home = join(dir, 'dev -- work')
    mkdirSync(home)
    writeFileSync(join(home, 'node'), '#!/bin/sh\n', { mode: 0o755 })
    const orcad = `${home}/1.4.274/orcad.js --json --bind 127.0.0.1 --port 6768`
    const lines = [
      `    0 /usr/bin/su nobody -s /bin/sh -c ${home}/node ${orcad}`,
      `65534 ${home}/node --max-old-space-size=4096 ${orcad}`
    ]
    writeFileSync(join(dir, 'ps'), `${lines.join('\n')}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount?.uid).toBe('65534')
  })

  // A server whose args start with its entry (no runtime word) leaves the entry's directory as
  // the "runtime": a directory is searchable (-x) but runs nothing, so it never counts.
  it('does not take a directory for an executable runtime', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wsl-facts-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'slot-dir'))
    const orcad = `${dir}/slot-dir/orcad.js --json --bind 127.0.0.1 --port 6768`
    writeFileSync(join(dir, 'ps'), `65534 ${orcad}\n`)
    const facts = run(wslAccountFactsCommand({ processes: `cat '${join(dir, 'ps')}'` }))
    expect(facts?.otherServerAccount).toBeUndefined()
  })

  // #65477: stock Fedora WSL has no awk and no procps; the scan reads /proc there instead.
  it.each([
    ['with awk and ps', ''],
    ['without awk or ps', 'awk() { return 127; }; ps() { return 127; };']
  ])("names another account's managed orcad %s", (_label, shadow) => {
    const proc = mkdtempSync(join(tmpdir(), 'orca-wsl-proc-'))
    dirs.push(proc)
    const me = String(process.getuid?.())
    const orcad = (home: string): string[] => [
      'node',
      `${home}/.orca-remote/1.4.274/orcad.js`,
      '--json',
      '--bind',
      '127.0.0.1'
    ]
    const processes: [string, string, string[]][] = [
      // This account's own orcad is never a peer, and an argv without the entry never matches.
      ['200', me, orcad('/home/me')],
      ['300', '1002', ['node', '/srv/app.js', '--json']],
      ['400', '0', orcad('/root')]
    ]
    const ps = processes.map(([, uid, argv]) => `${uid} ${argv.join(' ')}`)
    mkdirSync(join(proc, 'self'))
    for (const [pid, uid, argv] of processes) {
      mkdirSync(join(proc, pid))
      writeFileSync(
        join(proc, pid, 'status'),
        `Name:\tnode\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`
      )
      writeFileSync(join(proc, pid, 'cmdline'), `${argv.join('\u0000')}\u0000`)
    }
    writeFileSync(join(proc, 'ps'), `${ps.join('\n')}\n`)
    // With ps the list is ps's; without it, the same answer comes from the fake /proc.
    const processesSource = shadow ? undefined : `cat '${join(proc, 'ps')}'`
    const facts = run(
      `${shadow} ${wslAccountFactsCommand({ procRoot: proc, ...(processesSource ? { processes: processesSource } : {}) })}`
    )
    expect(facts?.otherServerAccount?.uid).toBe('0')
  })
})

describe('WSL account facts parsing', () => {
  it("refuses output that isn't the probe's, and reads a missing key as none", () => {
    expect(
      readWslAccountFacts('Welcome to Ubuntu', '__ORCA_WSL_KEY__ ', '__ORCA_WSL_PEER__  ')
    ).toBeNull()
    expect(
      readWslAccountFacts(
        '__ORCA_WSL_USER__ 1001 qauser',
        '__ORCA_WSL_KEY__ ',
        '__ORCA_WSL_PEER__  '
      )
    ).toEqual({ account: { uid: '1001', name: 'qauser' }, ownKey: null })
  })
})

// #49180 repro: after the default user became qauser, Orca deployed a new server for it and then
// refused it as foreign. The check runs on the facts, before anything is deployed.
describe('an unpinned host whose default account lacks the paired key', () => {
  const qauser = { account: { uid: '1001', name: 'qauser' }, ownKey: 'QQQQ' }
  it('is refused before deploy unless that account holds the key or the host is pinned', async () => {
    expect(() => refuseUnpairedHostAccount('Ubuntu', qauser, 'RRRR')).toThrow(/qauser/)
    expect(() => refuseUnpairedHostAccount('Ubuntu', { ...qauser, ownKey: null }, 'RRRR')).toThrow(
      /qauser/
    )
    expect(() => refuseUnpairedHostAccount('Ubuntu', qauser, 'QQQQ')).not.toThrow()
    expect(() => refuseUnpairedHostAccount('Ubuntu', qauser, undefined)).not.toThrow()
    await withWslHostLinuxUser('Ubuntu', 'root', async () =>
      expect(() => refuseUnpairedHostAccount('Ubuntu', qauser, 'RRRR')).not.toThrow()
    )
  })
})

// A pinned account's changed key is only a hint before deploy: the server may still prove the
// paired key, so only the handshake's refusal seals (wsl-orcad-pairing-identity.test.ts).
describe('a pinned host whose account now holds another key', () => {
  const qauser = { account: { uid: '1001', name: 'qauser' }, ownKey: 'QQQQ' }
  it('flags a readable mismatch of the pinned account without refusing the deploy', async () => {
    await withWslHostLinuxUser('Ubuntu', 'qauser', async () => {
      expect(refuseUnpairedHostAccount('Ubuntu', qauser, 'RRRR')).toBe(true)
      expect(refuseUnpairedHostAccount('Ubuntu', { ...qauser, ownKey: null }, 'RRRR')).toBe(false)
      expect(refuseUnpairedHostAccount('Ubuntu', qauser, 'QQQQ')).toBe(false)
    })
  })
})
