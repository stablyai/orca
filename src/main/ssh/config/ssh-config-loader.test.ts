import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as OsModule from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchSshConfigHosts } from './ssh-config-host-picker'
import {
  loadUserSshConfig,
  loadUserSshConfigText,
  parseSshConfig,
  sshConfigHostsToTargets
} from './ssh-config-parser'

const { homedirMock, hostnameMock, userInfoMock } = vi.hoisted(() => ({
  homedirMock: vi.fn(() => '/home/testuser'),
  hostnameMock: vi.fn(() => 'workstation.example.com'),
  userInfoMock: vi.fn(() => ({ username: 'testuser', uid: 1001 }))
}))

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof OsModule>('os')
  return {
    ...actual,
    homedir: homedirMock,
    hostname: hostnameMock,
    userInfo: userInfoMock
  }
})

const originalEnv = { ...process.env }
const tempDirs: string[] = []

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) {
      delete process.env[key]
    }
  }
  Object.assign(process.env, originalEnv)
  homedirMock.mockImplementation(() => '/home/testuser')
  hostnameMock.mockImplementation(() => 'workstation.example.com')
  userInfoMock.mockImplementation(() => ({ username: 'testuser', uid: 1001 }))

  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeHome(prefix = 'orca-ssh-config-'): string {
  const home = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(home)
  homedirMock.mockReturnValue(home)
  mkdirSync(join(home, '.ssh'), { recursive: true })
  return home
}

function writeFile(root: string, relativePath: string, content: string): string {
  const fullPath = join(root, relativePath)
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf-8')
  return fullPath
}

describe('loadUserSshConfig', () => {
  it('preserves literal backslashes in quoted identity paths', () => {
    const home = makeHome()
    writeFile(
      home,
      '.ssh/config',
      String.raw`Host windows-key
  IdentityFile "C:\Users\Test User\.ssh\id_ed25519"
  IdentityAgent "/tmp/agent\socket"
Host escaped-key
  IdentityFile "/keys/a\"b\\c\'d"
Host unquoted-key
  IdentityFile C:\Users\My\ Keys\\id_ed25519
`
    )

    expect(loadUserSshConfig()).toEqual([
      {
        host: 'windows-key',
        identityFile: String.raw`C:\Users\Test User\.ssh\id_ed25519`,
        identityAgent: String.raw`/tmp/agent\socket`
      },
      { host: 'escaped-key', identityFile: String.raw`/keys/a"b\c'd` },
      { host: 'unquoted-key', identityFile: String.raw`C:\Users\My Keys\id_ed25519` }
    ])
  })

  it('tokenizes quotes, escaped spaces and # like OpenSSH', () => {
    const home = makeHome()
    writeFile(home, '.ssh/my configs/a', 'Host single-include\n')
    writeFile(home, '.ssh/my configs/b', 'Host escaped-include\n')
    writeFile(
      home,
      '.ssh/config',
      String.raw`Include '~/.ssh/my configs/a'
Include ~/.ssh/my\ configs/b
Host 'quoted-key' team#1 # comment
  IdentityFile '/keys/my "work" key'
`
    )

    expect(loadUserSshConfig()).toEqual([
      { host: 'single-include' },
      { host: 'escaped-include' },
      { host: 'quoted-key', identityFile: '/keys/my "work" key' },
      { host: 'team#1', identityFile: '/keys/my "work" key' }
    ])
  })

  it('supports OrbStack includes, Include= syntax, quoted paths, and multiple pathnames', () => {
    const home = makeHome()
    writeFile(
      home,
      '.ssh/config',
      [
        'Include ~/.orbstack/ssh/config',
        'Include=extras/dev.conf "quoted configs/team ssh.conf"'
      ].join('\n')
    )
    writeFile(home, '.orbstack/ssh/config', 'Host orb\n  HostName 100.100.100.1\n')
    writeFile(home, '.ssh/extras/dev.conf', 'Host dev\n  HostName dev.example.com\n')
    writeFile(home, '.ssh/quoted configs/team ssh.conf', 'Host team\n  HostName team.example.com\n')

    expect(loadUserSshConfig().map((host) => host.host)).toEqual(['orb', 'dev', 'team'])
  })

  it('supports relative includes, ${VAR}, and local % tokens', () => {
    const home = makeHome()
    process.env.ORCA_SSH_INCLUDE = 'from-env.conf'
    writeFile(
      home,
      '.ssh/config',
      [
        'Include relative.conf ${ORCA_SSH_INCLUDE}',
        'Include %d/.ssh/from-home.conf',
        'Include %u/%i.conf',
        'Include %%literal.conf'
      ].join('\n')
    )
    writeFile(home, '.ssh/relative.conf', 'Host relative\n  HostName relative.example.com\n')
    writeFile(home, '.ssh/from-env.conf', 'Host env\n  HostName env.example.com\n')
    writeFile(home, '.ssh/from-home.conf', 'Host from-home\n  HostName home.example.com\n')
    writeFile(home, '.ssh/testuser/1001.conf', 'Host by-user-id\n  HostName token.example.com\n')
    writeFile(home, '.ssh/%literal.conf', 'Host literal\n  HostName literal.example.com\n')

    expect(loadUserSshConfig().map((host) => host.host)).toEqual([
      'relative',
      'env',
      'from-home',
      'by-user-id',
      'literal'
    ])
  })

  it('expands Include directives inside Host and Match blocks and resumes the enclosing block', () => {
    const home = makeHome()
    writeFile(
      home,
      '.ssh/config',
      [
        'Host base',
        '  HostName base.example.com',
        '  Include nested/inside-host-*.conf',
        '  User alice',
        'Match host *.internal',
        '  Include nested/inside-match.conf',
        '  User matchuser',
        'Host after',
        '  HostName after.example.com'
      ].join('\n')
    )
    writeFile(home, '.ssh/nested/inside-host-a.conf', 'Host inner\n  HostName inner.example.com\n')
    writeFile(
      home,
      '.ssh/nested/inside-host-b.conf',
      '  Port 2200\nHost inner-b\n  HostName inner-b.example.com\n'
    )
    writeFile(
      home,
      '.ssh/nested/inside-match.conf',
      'Host matched\n  HostName matched.example.com\n'
    )

    // OpenSSH reads each included file and the lines after the Include in the enclosing block,
    // so the second file's leading Port and the trailing User stay on base.
    expect(loadUserSshConfig()).toEqual([
      { host: 'base', hostname: 'base.example.com', port: 2200, user: 'alice' },
      { host: 'inner', hostname: 'inner.example.com' },
      { host: 'inner-b', hostname: 'inner-b.example.com' },
      { host: 'matched', hostname: 'matched.example.com' },
      { host: 'after', hostname: 'after.example.com' }
    ])
  })

  it('terminates recursive includes and re-evaluates repeated includes', () => {
    const home = makeHome()
    writeFile(home, '.ssh/config', 'Include shared.conf shared.conf recursive.conf\n')
    writeFile(home, '.ssh/shared.conf', 'Host shared\n  HostName shared.example.com\n')
    writeFile(
      home,
      '.ssh/recursive.conf',
      'Include nested.conf\nHost recursive\n  HostName recursive.example.com\n'
    )
    writeFile(
      home,
      '.ssh/nested.conf',
      'Include recursive.conf\nHost nested\n  HostName nested.example.com\n'
    )

    expect(loadUserSshConfigText().match(/^Host shared$/gm)).toHaveLength(2)
    expect(loadUserSshConfig().map((host) => host.host)).toEqual(['shared', 'nested', 'recursive'])
  })

  it('bounds exponential nested Include DAGs without dropping normal repeated includes', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const home = makeHome()
      for (let i = 0; i < 14; i++) {
        writeFile(home, `.ssh/l${i}.conf`, `Include l${i + 1}.conf l${i + 1}.conf\n`)
      }
      writeFile(home, '.ssh/l14.conf', 'Host leaf\n  HostName leaf.example.com\n')
      writeFile(home, '.ssh/config', 'Include l0.conf\n')

      const expanded = loadUserSshConfigText()
      const matches = expanded.match(/^Host leaf$/gm) ?? []
      expect(matches.length).toBeGreaterThan(0)
      expect(matches.length).toBeLessThan(2_000)
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })
})

describe('ssh config proxy opt-out', () => {
  it('imports ProxyJump/ProxyCommand none as no proxy, even ahead of a later value', () => {
    const hosts = parseSshConfig(
      [
        'Host bastion',
        '  HostName bastion.example.com',
        '  ProxyJump none',
        '  ProxyJump later-jump',
        'Host direct',
        '  ProxyCommand None',
        'Host web',
        '  ProxyJump bastion'
      ].join('\n')
    )

    const expected = [
      { alias: 'bastion', jumpHost: undefined, proxyCommand: undefined },
      { alias: 'direct', jumpHost: undefined, proxyCommand: undefined },
      { alias: 'web', jumpHost: 'bastion', proxyCommand: undefined }
    ]
    expect(
      sshConfigHostsToTargets(hosts, new Set()).map((target) => ({
        alias: target.label,
        jumpHost: target.jumpHost,
        proxyCommand: target.proxyCommand
      }))
    ).toEqual(expected)
    expect(
      searchSshConfigHosts(hosts, []).hosts.map((summary) => ({
        alias: summary.alias,
        jumpHost: summary.jumpHost,
        proxyCommand: summary.proxyCommand
      }))
    ).toEqual(expected)
  })
})

describe('ssh config removed hosts', () => {
  it('names every removed host, past the list limit and whatever the search', () => {
    const hosts = Array.from({ length: 140 }, (_, index) => ({ host: `web${index}` }))
    const result = searchSshConfigHosts(
      hosts,
      [{ configHost: 'web130', label: 'web130' }],
      'web1',
      ['web2', 'WEB120', 'web130', 'gone']
    )

    expect(result.removedAliases).toEqual(['web2', 'web120'])
    expect(searchSshConfigHosts(hosts, [], '', ['web120']).hosts).toHaveLength(100)
  })
})

describe('ssh config host search', () => {
  it('folds Turkish casing, typographic quotes, final sigma and decomposed accents', () => {
    const hosts = parseSshConfig(
      [
        'Host İstanbul-prod',
        '  HostName prod.example.com',
        'Host alex',
        '  HostName Alex’s-MacBook.local',
        'Host greek',
        '  User ς-user',
        'Host cafe',
        '  HostName Cafe\u0301.example.com'
      ].join('\n')
    )
    const matches = (query: string) =>
      searchSshConfigHosts(hosts, [], query).hosts.map((summary) => summary.alias)

    expect(matches('istanbul')).toEqual(['İstanbul-prod'])
    expect(matches("alex's")).toEqual(['alex'])
    expect(matches('σ-user')).toEqual(['greek'])
    expect(matches('café')).toEqual(['cafe'])
  })
})

describe('ssh config repeated Host aliases', () => {
  it('merges every block naming an alias into one entry, first value winning', () => {
    const hosts = parseSshConfig(
      [
        'Host web1',
        '  HostName 10.0.0.1',
        '  User admin',
        'Host web2',
        '  HostName 10.0.0.2',
        'Host web1 web2',
        '  User deploy',
        '  Port 2200',
        '  IdentityFile /keys/deploy_ed25519'
      ].join('\n')
    )

    expect(
      hosts.map(({ host, hostname, user, port, identityFile }) => ({
        host,
        hostname,
        user,
        port,
        identityFile
      }))
    ).toEqual([
      {
        host: 'web1',
        hostname: '10.0.0.1',
        user: 'admin',
        port: 2200,
        identityFile: '/keys/deploy_ed25519'
      },
      {
        host: 'web2',
        hostname: '10.0.0.2',
        user: 'deploy',
        port: 2200,
        identityFile: '/keys/deploy_ed25519'
      }
    ])
  })

  it('keeps whichever of ProxyJump and ProxyCommand comes first across blocks', () => {
    const hosts = parseSshConfig(
      [
        'Host jump-first',
        '  ProxyJump bastion',
        'Host command-first',
        '  ProxyCommand nc %h %p',
        'Host jump-none',
        '  ProxyJump none',
        'Host jump-first command-first jump-none',
        '  ProxyCommand ssh -W %h:%p gateway',
        '  ProxyJump other-bastion'
      ].join('\n')
    )

    expect(
      sshConfigHostsToTargets(hosts, new Set()).map((target) => ({
        alias: target.label,
        jumpHost: target.jumpHost,
        proxyCommand: target.proxyCommand
      }))
    ).toEqual([
      { alias: 'jump-first', jumpHost: 'bastion', proxyCommand: undefined },
      { alias: 'command-first', jumpHost: undefined, proxyCommand: 'nc %h %p' },
      { alias: 'jump-none', jumpHost: undefined, proxyCommand: 'ssh -W %h:%p gateway' }
    ])
  })
})

describe('ssh config HostName tokens', () => {
  it('expands %h to each lowercased alias and %% to %, leaving plain HostNames unchanged', () => {
    const hosts = parseSshConfig(
      [
        'Host dev1 Dev2',
        '  HostName %h.corp.example.com',
        'Host odd',
        '  HostName 100%%.example.com',
        'Host plain',
        '  HostName 10.0.0.5'
      ].join('\n')
    )

    expect(hosts.map(({ host, hostname }) => [host, hostname])).toEqual([
      ['dev1', 'dev1.corp.example.com'],
      ['Dev2', 'dev2.corp.example.com'],
      ['odd', '100%.example.com'],
      ['plain', '10.0.0.5']
    ])
  })
})
