import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { splitOpenSshArguments } from '../config/ssh-config-arguments'
import { resolveEffectiveSshEndpoint } from '../connection/ssh-connect-config'
import { SshConnectionStore } from '../targets/ssh-connection-store'
import { buildSshArgs, buildSshArgsForSocket, refreshSystemSshTrust } from './system-ssh-args'
import { findSystemSsh } from './system-ssh-binary'
import { forwardedAgentOption } from './system-ssh-host-key-args'
import { translateSshArgsToSftpArgs } from './file-transfer/system-ssh-sftp-args'

it('binds the admitted account, host and port while retaining the alias for identity settings', () => {
  const target = {
    id: 'fixture',
    label: 'box',
    configHost: 'box',
    source: 'ssh-config' as const,
    host: 'saved.example',
    port: 22,
    username: 'saved',
    systemSshConnectionReuse: false
  }
  const resolvedConfig = parseSshGOutput('hostname admitted.example\nport 2222\nuser admitted\n')
  const policy = { strict: true, knownHostsKey: 'fixture', refreshTrust: async () => undefined }
  const initial = buildSshArgsForSocket(target, { resolvedConfig }, null)
  expect(initial).not.toContain('-l')
  expect(initial).not.toContain('Hostname=admitted.example')
  for (const changed of [false, true]) {
    const args = buildSshArgsForSocket(
      target,
      {
        hostKeyPolicy: policy,
        resolvedConfig,
        currentKnownHosts: { changed, files: [] }
      },
      null
    )
    expect(args).toContain('Hostname=admitted.example')
    expect(args).toContain('CanonicalizeHostname=no')
    expect(args[args.indexOf('-l') + 1]).toBe('admitted')
    expect(args[args.indexOf('-p') + 1]).toBe('2222')
    expect(args.slice(-2)).toEqual(['--', 'box'])
    expect(translateSshArgsToSftpArgs(args)).toEqual(
      expect.arrayContaining(['Hostname=admitted.example', 'Port=2222', 'User=admitted'])
    )
  }
})

const client = findSystemSsh()

it('checks the admitted implicit lookup in the child, including port fallback and SFTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca lookup guard '))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const resolvedConfig = parseSshGOutput('hostname fixture\nport 2222\nuser test')
  const target = { id: 'fixture', host: 'fixture', label: 'fixture', port: 2222, username: 'test' }
  const hostKeyPolicy = {
    strict: true,
    knownHostsKey: 'test',
    supportsKnownHostsCommand: true,
    refreshTrust: async () => undefined
  }
  const login = async () =>
    buildSshArgsForSocket(
      target,
      await refreshSystemSshTrust({
        hostKeyPolicy,
        resolvedConfig,
        lookupFile: join(dir, 'known_hosts')
      }),
      null
    )
  const check = async (args: string[], reason: string, lookup: string, alias = 'fixture') => {
    const option = args.find((arg) => arg.startsWith('KnownHostsCommand='))
    const [program, ...argv] = splitOpenSshArguments(option!.slice('KnownHostsCommand='.length))
    expect(program).toBe(process.execPath.replaceAll('\\', '/'))
    const tokens = new Map([
      ['%I', reason],
      ['%H', lookup],
      ['%k', alias],
      ['%n', 'fixture'],
      ['%h', 'fixture'],
      ['%p', '2222']
    ])
    return promisify(execFile)(
      process.execPath,
      argv.map((arg) => tokens.get(arg) ?? arg),
      { timeout: 5000 }
    )
  }
  const primary = '[fixture]:2222'
  const ssh = await login()
  const sftp = translateSshArgsToSftpArgs(await login())
  await expect(check(ssh, 'ORDER', primary)).resolves.toMatchObject({ stdout: '' })
  await expect(check(ssh, 'HOSTNAME', 'other', 'other')).rejects.toMatchObject({ code: 1 })
  await expect(check(ssh, 'HOSTNAME', primary)).resolves.toMatchObject({ stdout: '' })
  // The bare lookup is valid only as a secondary pass for this same login.
  await expect(check(sftp, 'HOSTNAME', 'fixture')).rejects.toMatchObject({ code: 1 })
  await expect(check(ssh, 'HOSTNAME', 'fixture')).resolves.toMatchObject({ stdout: '' })
  await expect(check(sftp, 'ADDRESS', '[127.0.0.1]:2222')).resolves.toMatchObject({ stdout: '' })
})

it('retains literal backslashes for a legacy agent path parser', () => {
  const agent = String.raw`\\.\pipe\fixture`
  const args = buildSshArgsForSocket(
    { id: 'fixture', label: 'fixture', host: 'fixture', port: 22, username: 'test' },
    {
      hostKeyPolicy: {
        strict: true,
        knownHostsKey: 'fixture',
        forwardAgent: agent,
        legacyAgentPath: true,
        refreshTrust: async () => undefined
      }
    },
    null
  )
  expect(args).toContain(`IdentityAgent="${agent}"`)
})

it.runIf(client)('preserves repeated backslashes in an admitted forwarding socket', async () => {
  const agent = String.raw`/tmp/fixture\\agent/socket`
  const inspect = async (args: string[]) => {
    const { stdout } = await promisify(execFile)(client!, ['-F', 'none', '-G', ...args], {
      timeout: 5000,
      windowsHide: true
    })
    return parseSshGOutput(stdout).identityAgent
  }
  const modern = await inspect(['-o', forwardedAgentOption(agent), '--', 'localhost'])
  const args = buildSshArgsForSocket(
    { id: 'fixture', label: 'fixture', host: '127.0.0.1', port: 22, username: 'test' },
    {
      hostKeyPolicy: {
        strict: true,
        knownHostsKey: 'test',
        forwardAgent: agent,
        legacyAgentPath: modern !== agent,
        refreshTrust: async () => undefined
      }
    },
    null
  )
  expect(await inspect(args)).toBe(agent)
})

it.runIf(client).each([true, false])(
  'keeps the admitted host key alias and agent socket for SSH and SFTP with reuse %s',
  async (reuse) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-lookup-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'config')
    const agent = join(dir, 'approved agent')
    const target = {
      id: 'fixture',
      label: 'fixture',
      configHost: 'fixture',
      host: 'fixture',
      port: 22,
      username: 'admitted',
      systemSshConnectionReuse: reuse
    }
    const inspect = async (args: string[]) => {
      const result = await promisify(execFile)(client!, ['-F', file, '-G', ...args], {
        timeout: 5000,
        windowsHide: true
      })
      return parseSshGOutput(result.stdout)
    }
    writeFileSync(
      file,
      `Host fixture\n HostName 127.0.0.1\n HostKeyAlias original\n IdentityAgent "${agent}"\n ForwardAgent yes\n`
    )
    const resolvedConfig = await inspect(['--', 'fixture'])
    expect(resolvedConfig.identityAgent).toBe(agent)
    writeFileSync(file, `Host fixture\n HostKeyAlias changed\n IdentityAgent "${dir}/changed"\n`)
    const hostKeyPolicy = {
      strict: true,
      knownHostsKey: 'fixture',
      forwardAgent: agent,
      refreshTrust: async () => undefined
    }
    const args = buildSshArgsForSocket(
      target,
      { resolvedConfig, hostKeyPolicy },
      reuse ? join(dir, 'master') : null
    )
    for (const login of [args, translateSshArgsToSftpArgs(args)]) {
      expect(await inspect(login)).toMatchObject({
        hostKeyAlias: 'original',
        identityAgent: agent,
        forwardAgent: true
      })
    }
  }
)

it.runIf(client)(
  'retains Match canonical identity and proxy settings for the original route',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-canonical-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'config')
    const config = [
      'Host fixture',
      '  HostName 127.0.0.1',
      '  User "John Doe"',
      '  Port 2222',
      '  CanonicalizeHostname yes',
      '  IdentityAgent none',
      'Match canonical',
      '  IdentityFile canonical-key',
      '  ProxyCommand fixture-proxy %h %p'
    ].join('\n')
    writeFileSync(file, config)
    // Only print the effective settings. Never start a login or a proxy.
    const inspect = async (args: string[]) => {
      const result = await promisify(execFile)(client!, ['-F', file, '-G', ...args], {
        timeout: 5000,
        windowsHide: true
      })
      return parseSshGOutput(result.stdout)
    }
    const resolvedConfig = await inspect(['--', 'fixture'])
    expect(resolvedConfig.identityFile).toContain('canonical-key')
    expect(resolvedConfig.proxyCommand).toContain('fixture-proxy')
    writeFileSync(
      file,
      config
        .replace('127.0.0.1', '127.0.0.2')
        .replace('John Doe', 'changed')
        .replace('2222', '2223')
    )
    const target = {
      id: 'box',
      label: 'box',
      configHost: 'fixture',
      host: 'fixture',
      port: 22,
      username: 'saved'
    }
    const hostKeyPolicy = {
      strict: true,
      knownHostsKey: 'fixture',
      refreshTrust: async () => undefined
    }
    const args = buildSshArgsForSocket(target, { hostKeyPolicy, resolvedConfig }, null)
    for (const login of [args, translateSshArgsToSftpArgs(args)]) {
      expect(await inspect(login)).toMatchObject({
        hostname: '127.0.0.1',
        port: 2222,
        user: 'John Doe',
        identityFile: resolvedConfig.identityFile,
        proxyCommand: resolvedConfig.proxyCommand
      })
    }
  }
)

it.each(['John Doe', 'Domain\\A "Name"', "#team's account"])(
  'preserves the single login name %s as one SFTP configuration value',
  (user) => {
    const args = translateSshArgsToSftpArgs(['-l', user, '--', 'fixture'])
    expect(splitOpenSshArguments(args[1]!.slice('User='.length))).toEqual([user])
    expect(args.slice(-2)).toEqual(['--', 'fixture'])
  }
)

it('requires a resolved account and endpoint before reusing a policy-bound alias', () => {
  const target = {
    id: 'fixture',
    label: 'box',
    configHost: 'box',
    source: 'ssh-config' as const,
    host: 'saved.example',
    port: 22,
    username: 'saved'
  }
  const hostKeyPolicy = { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
  for (const resolvedConfig of [
    null,
    parseSshGOutput('hostname admitted.example\nport 22\n'),
    parseSshGOutput('hostname admitted.example\nport 0\nuser admitted\n')
  ]) {
    expect(() => buildSshArgsForSocket(target, { hostKeyPolicy, resolvedConfig }, null)).toThrow(
      'Cannot confirm the SSH login'
    )
  }
})

it('quotes literal percent signs only in token-expanding trust paths', () => {
  const args = buildSshArgsForSocket(
    { id: 'test', label: 'test', host: 'fixture', port: 22, username: 'dev' },
    {
      hostKeyPolicy: {
        strict: false,
        ask: true,
        knownHostsKey: 'fixture',
        refreshTrust: async () => undefined,
        sessionFile: '/tmp/literal%q/known hosts',
        globalFiles: ['/tmp/global%q/known hosts']
      },
      probeObservation: { file: '/tmp/literal%q/probe' }
    },
    null
  )
  expect(args).toContain('UserKnownHostsFile="/tmp/literal%%q/known hosts"')
  expect(args).toContain('GlobalKnownHostsFile="/tmp/global%q/known hosts"')
  expect(args.find((arg) => arg.startsWith('KnownHostsCommand='))).toContain(
    'orca %I %f "/tmp/literal%%q/probe"'
  )
})

it('keeps alias routing until the user edits the host or port', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-args-'))
  onTestFinished(async () => {
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  })
  const targets = new SshConnectionStore(
    createSqliteTestStore(Store, { dataFile: join(dir, 'data.json') })
  )
  const imported = targets.addTarget({
    label: 'prod',
    configHost: 'prod',
    host: '10.0.0.5',
    port: 22,
    username: 'deploy',
    source: 'ssh-config'
  })

  const relabeled = targets.updateTarget(imported.id, {
    label: 'Production',
    host: '10.0.0.5',
    source: 'manual'
  })
  expect(buildSshArgs(relabeled!)).not.toContain('Hostname=10.0.0.5')
  const resolved = parseSshGOutput('hostname 10.0.0.5\nport 2222\n')
  expect(resolveEffectiveSshEndpoint(relabeled!, resolved).port).toBe(2222)

  const moved = targets.updateTarget(imported.id, { host: '10.0.0.6', source: 'manual' })
  const args = buildSshArgs(moved!)
  expect(args.slice(args.indexOf('Hostname=10.0.0.6') - 1)).toEqual([
    '-o',
    'Hostname=10.0.0.6',
    '--',
    'deploy@prod'
  ])

  targets.updateTarget(imported.id, { port: 2222 })
  const edited = targets.updateTarget(imported.id, { port: 22 })!
  expect(buildSshArgs(edited).slice(-4)).toEqual(['-p', '22', '--', 'deploy@prod'])
  expect(resolveEffectiveSshEndpoint(edited, resolved).port).toBe(22)
})

it('preserves agent socket paths through OpenSSH option parsing', () => {
  const target = {
    id: 'dev',
    label: 'dev',
    host: 'dev',
    port: 22,
    username: 'me',
    systemSshConnectionReuse: false
  }
  expect(buildSshArgs({ ...target, identityAgent: '#socket' })).toContain('IdentityAgent="#socket"')
  expect(
    buildSshArgs({ ...target, identityAgent: '~/Library/Group Containers/1Password/agent.sock' })
  ).toContain('IdentityAgent="~/Library/Group Containers/1Password/agent.sock"')
  expect(buildSshArgs({ ...target, identityAgent: String.raw`\\.\pipe\agent` })).toContain(
    String.raw`IdentityAgent=\\.\pipe\agent`
  )
})
