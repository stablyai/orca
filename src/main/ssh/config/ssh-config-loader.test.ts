import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as OsModule from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchSshConfigHosts } from './ssh-config-host-picker'
import {
  loadUserSshConfig,
  loadUserSshConfigWithText,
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
const LARGE_INCLUDE_LINE_COUNT = 150_000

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

  it('expands glob includes in lexical order', () => {
    const home = makeHome()
    writeFile(home, '.ssh/config', 'Include conf.d/*.conf\n')
    writeFile(home, '.ssh/conf.d/20-second.conf', 'Host second\n  HostName second.example.com\n')
    writeFile(home, '.ssh/conf.d/10-first.conf', 'Host first\n  HostName first.example.com\n')

    expect(loadUserSshConfig().map((host) => host.host)).toEqual(['first', 'second'])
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

  it('continues parsing after a large included file', () => {
    const home = makeHome()
    writeFile(
      home,
      '.ssh/config',
      ['Include large.conf', 'Host after', '  HostName after.example.com'].join('\n')
    )
    writeFile(home, '.ssh/large.conf', '\n'.repeat(LARGE_INCLUDE_LINE_COUNT))

    expect(loadUserSshConfig()).toEqual([
      {
        host: 'after',
        hostname: 'after.example.com'
      }
    ])
  })

  it('ignores unset env includes and target-dependent tokens', () => {
    const home = makeHome()
    writeFile(
      home,
      '.ssh/config',
      ['Include ${MISSING_INCLUDE}', 'Include %h/skipped.conf', 'Include valid.conf'].join('\n')
    )
    writeFile(home, '.ssh/valid.conf', 'Host valid\n  HostName valid.example.com\n')

    expect(loadUserSshConfig().map((host) => host.host)).toEqual(['valid'])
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

    const { hosts, text } = loadUserSshConfigWithText()
    expect(text.match(/^Host shared$/gm)).toHaveLength(2)
    expect(hosts.map((host) => host.host)).toEqual(['shared', 'nested', 'recursive'])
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

describe('ssh config flag values', () => {
  it('reads true as yes for IdentitiesOnly, GSSAPIAuthentication and ProxyUseFdpass', () => {
    const [host] = parseSshConfig(
      [
        'Host box',
        '  HostName 1.2.3.4',
        '  IdentitiesOnly true',
        '  GSSAPIAuthentication TRUE',
        '  ProxyUseFdpass True'
      ].join('\n')
    )

    expect(host).toMatchObject({
      identitiesOnly: true,
      gssapiAuthentication: true,
      proxyUseFdpass: true
    })
  })
})

describe('ssh config IdentityFile', () => {
  it('records IdentityFile none unless an explicit key is configured and propagates it to targets', () => {
    const hosts = parseSshConfig(
      [
        'Host no-key',
        '  HostName no-key.example.com',
        '  IdentityFile none',
        'Host no-key-caps',
        '  IdentityFile None',
        'Host multi-key',
        '  IdentityFile /keys/primary',
        '  IdentityFile /keys/fallback',
        'Host none-then-key',
        '  IdentityFile none',
        '  IdentityFile /keys/explicit',
        'Host key-then-none',
        '  IdentityFile /keys/explicit',
        '  IdentityFile none'
      ].join('\n')
    )

    expect(
      hosts.map((entry) => ({
        host: entry.host,
        identityFile: entry.identityFile,
        identityFileNone: entry.identityFileNone
      }))
    ).toEqual([
      { host: 'no-key', identityFile: undefined, identityFileNone: true },
      { host: 'no-key-caps', identityFile: undefined, identityFileNone: true },
      { host: 'multi-key', identityFile: '/keys/primary', identityFileNone: undefined },
      { host: 'none-then-key', identityFile: '/keys/explicit', identityFileNone: undefined },
      { host: 'key-then-none', identityFile: '/keys/explicit', identityFileNone: undefined }
    ])

    expect(
      sshConfigHostsToTargets(hosts, new Set()).map((target) => ({
        label: target.label,
        identityFile: target.identityFile,
        identityFileNone: target.identityFileNone
      }))
    ).toEqual([
      { label: 'no-key', identityFile: undefined, identityFileNone: true },
      { label: 'no-key-caps', identityFile: undefined, identityFileNone: true },
      { label: 'multi-key', identityFile: '/keys/primary', identityFileNone: undefined },
      { label: 'none-then-key', identityFile: '/keys/explicit', identityFileNone: undefined },
      { label: 'key-then-none', identityFile: '/keys/explicit', identityFileNone: undefined }
    ])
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

  it('skips a block for an alias its negated pattern matches', () => {
    const hosts = parseSshConfig(
      [
        'Host web1',
        '  HostName web.example.com',
        'Host web1 other !web?',
        '  Port 2200',
        'Host web2 web3 !WEB?',
        '  User deploy',
        'Host Web !web',
        '  User kept'
      ].join('\n')
    )

    expect(hosts.map(({ host, port, user }) => ({ host, port, user }))).toEqual([
      { host: 'web1', port: undefined, user: undefined },
      { host: 'other', port: 2200, user: undefined },
      { host: 'web2', port: undefined, user: 'deploy' },
      { host: 'web3', port: undefined, user: 'deploy' },
      { host: 'Web', port: undefined, user: 'kept' }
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

describe('ssh config defaults from top-level lines and wildcard Host blocks', () => {
  it('applies defaults to matching aliases in file order, including mixed catch-alls', () => {
    const hosts = parseSshConfig(
      [
        'IdentityAgent /tmp/agent.sock',
        'Host * !bastion',
        '  User deploy',
        '  Port 2200',
        '  ProxyJump bastion',
        'Host web',
        '  HostName 10.0.0.1',
        '  User ops',
        'Host bastion',
        '  HostName 10.0.0.9',
        'Host *.corp',
        '  HostName %h.example.com',
        'Host * db.corp',
        '  Port 2222'
      ].join('\n')
    )
    expect(hosts).toEqual([
      {
        host: 'web',
        hostname: '10.0.0.1',
        user: 'deploy',
        port: 2200,
        proxyJump: 'bastion',
        inheritedProxy: true,
        identityAgent: '/tmp/agent.sock',
        inheritedIdentityAgent: true
      },
      {
        host: 'bastion',
        hostname: '10.0.0.9',
        port: 2222,
        identityAgent: '/tmp/agent.sock',
        inheritedIdentityAgent: true
      },
      {
        host: 'db.corp',
        hostname: 'db.corp.example.com',
        user: 'deploy',
        port: 2200,
        proxyJump: 'bastion',
        inheritedProxy: true,
        identityAgent: '/tmp/agent.sock',
        inheritedIdentityAgent: true
      }
    ])
  })

  it("stores a host's own IdentityFile over an earlier wildcard one, which only fills hosts without a key", () => {
    const hosts = parseSshConfig(
      [
        'IdentityFile none',
        'Host web1 *.corp',
        '  IdentityFile /keys/corp',
        'Host own own.corp',
        '  IdentityFile /keys/own',
        'Host web2 tok*',
        '  IdentityFile /keys/%n.key',
        'Host web1 web2',
        '  IdentityFile /keys/later',
        'Host plain a.corp tok1',
        'Host *',
        '  IdentityFile /keys/late'
      ].join('\n')
    )

    expect(hosts).toEqual([
      // A mixed Host line treats the aliases it names as its own, like a literal block.
      { host: 'web1', identityFile: '/keys/corp' },
      { host: 'own', identityFile: '/keys/own' },
      { host: 'own.corp', identityFile: '/keys/own' },
      { host: 'web2', identityFile: '/keys/%n.key' },
      { host: 'plain', identityFile: '/keys/late', inheritedIdentityFile: true },
      { host: 'a.corp', identityFile: '/keys/corp', inheritedIdentityFile: true },
      // A wildcard key with tokens makes the first key unknown, so later wildcard keys stay out.
      { host: 'tok1' }
    ])
  })

  it('leaves a key a Match block may set unknown, so later wildcard blocks do not fill it', () => {
    const hosts = parseSshConfig(
      [
        'Host *.corp',
        '  User corpuser',
        'Host *',
        '  IdentityFile none',
        'Match host web1',
        '  IdentityFile /keys/maybe',
        '  IdentitiesOnly yes',
        '  User matched',
        'Host *b*',
        '  IdentitiesOnly no',
        '  GSSAPIAuthentication yes',
        'Host web1',
        '  HostName 10.0.0.1',
        'Host *',
        '  User fallback',
        '  Port 2200',
        'Host db.corp'
      ].join('\n')
    )

    expect(hosts).toEqual([
      { host: 'web1', hostname: '10.0.0.1', port: 2200, gssapiAuthentication: true },
      { host: 'db.corp', user: 'corpuser', port: 2200, gssapiAuthentication: true }
    ])
  })

  it('reuses repeated globs within each Include without dropping later defaults', () => {
    const home = makeHome()
    writeFile(
      home,
      '.ssh/config',
      [
        'Host h1*',
        '  Include first.conf',
        'Host h2*',
        '  Include second.conf',
        'Host *',
        '  Port 2202',
        ...Array.from({ length: 1000 }, (_, i) => `Host h${i}`)
      ].join('\n')
    )
    writeFile(home, '.ssh/first.conf', 'Host h*\n  Port 2200\n'.repeat(1500))
    writeFile(home, '.ssh/second.conf', 'Host h*\n  Port 2201\n'.repeat(1500))

    const hosts = loadUserSshConfig()
    expect([hosts[101].port, hosts[215].port, hosts[827].port]).toEqual([2200, 2201, 2202])
  })

  it('scopes Includes under literal, glob and Match blocks, and keeps top-level lines after an Include global', () => {
    const home = makeHome()
    writeFile(
      home,
      '.ssh/config',
      [
        'Include top.conf',
        'Port 2300',
        'Host web1 db.corp',
        '  Include named.conf',
        'Host *.corp',
        '  Include corp.conf',
        'Match host nothing',
        '  Include match.conf',
        'Host web3 app'
      ].join('\n')
    )
    writeFile(home, '.ssh/top.conf', 'Host web*\n  User webuser\n')
    // Unlike ssh -G, an alias a nested Include names keeps that block's values (web2 here).
    writeFile(home, '.ssh/named.conf', 'Host web2 web*\n  IdentityAgent /tmp/named.sock\n')
    writeFile(home, '.ssh/corp.conf', 'Host *\n  HostName %h.example.com\n')
    writeFile(home, '.ssh/match.conf', 'Host *\n  User matched\n')

    expect(loadUserSshConfig()).toEqual([
      {
        host: 'web1',
        user: 'webuser',
        port: 2300,
        identityAgent: '/tmp/named.sock',
        inheritedIdentityAgent: true
      },
      { host: 'db.corp', port: 2300, hostname: 'db.corp.example.com' },
      { host: 'web2', user: 'webuser', port: 2300, identityAgent: '/tmp/named.sock' },
      { host: 'web3', user: 'webuser', port: 2300 },
      { host: 'app', port: 2300 }
    ])
  })
})

it('matches ? by UTF-8 byte and folds only ASCII letters when expanding %h', () => {
  expect(
    parseSshConfig(
      [
        'Host ?',
        ' User one',
        'Host ??',
        ' User two',
        'Host *',
        ' HostName %h.test',
        'Host ü Üabc'
      ].join('\n')
    )
  ).toEqual([
    { host: 'ü', user: 'two', hostname: 'ü.test' },
    { host: 'Üabc', hostname: 'Üabc.test' }
  ])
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
