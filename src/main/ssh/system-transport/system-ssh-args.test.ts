import { runProcess } from '@orca/process-host'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { parseSshGOutput, SSH_G_STDIO } from '../config/ssh-g-config-resolution'
import { resolveEffectiveSshEndpoint } from '../connection/ssh-connect-config'
import { SshConnectionStore } from '../targets/ssh-connection-store'
import { buildSshArgs, getOrcaControlSocketPath } from './system-ssh-args'
import { findSystemSsh } from './system-ssh-binary'

it('keeps ProxyJump without letting a configured RemoteCommand block the probe', async (ctx) => {
  const ssh = findSystemSsh()
  if (!ssh) {
    return ctx.skip('OpenSSH is unavailable')
  }
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-args-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const configFile = join(dir, 'ssh_config')
  writeFileSync(
    configFile,
    'Host prod\n  ProxyJump bastion\n  RequestTTY yes\n  RemoteCommand tmux new-session -A -s work\n'
  )
  const args = buildSshArgs(
    {
      id: 'prod',
      label: 'prod',
      source: 'ssh-config',
      configHost: 'prod',
      host: 'prod',
      port: 22,
      username: 'me'
    },
    { configFile }
  )
  const result = await runProcess({
    program: ssh,
    args: ['-G', ...args, 'echo ORCA-SYSTEM-SSH-OK'],
    stdio: SSH_G_STDIO,
    timeoutMs: 3000
  })
  expect(result.code, result.stderr).toBe(0)
  expect(result.stdout).toMatch(/^requesttty (?:no|false)$/m)
  expect(parseSshGOutput(result.stdout).proxyJump).toBe('bastion')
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

it('builds fail-closed shared-login-only args and escapes percent signs in the socket path', () => {
  const target = {
    id: 'prod',
    label: 'prod',
    host: 'prod.example',
    port: 2222,
    username: 'deploy',
    jumpHost: 'bastion',
    proxyCommand: 'nc %h %p'
  }
  const prevXdg = process.env.XDG_RUNTIME_DIR
  const dir = mkdtempSync(join(tmpdir(), 'o%h-'))
  process.env.XDG_RUNTIME_DIR = dir
  try {
    const controlPath = getOrcaControlSocketPath(target)
    if (controlPath) {
      expect(controlPath).toContain('%h')
    }
    expect(
      buildSshArgs(target, { sharedLoginOnly: true, configFile: '/tmp/ignored-ssh-config' })
    ).toEqual([
      '-F',
      '/dev/null',
      '-S',
      controlPath ? controlPath.replaceAll('%', '%%') : 'none',
      '-T',
      '-o',
      'ControlMaster=no',
      '-o',
      'ProxyCommand=false',
      '--',
      'orca-shared-login'
    ])
    expect(buildSshArgs(target, { sharedLoginOnly: true, disableControlMaster: true })).toEqual([
      '-F',
      '/dev/null',
      '-S',
      'none',
      '-T',
      '-o',
      'ControlMaster=no',
      '-o',
      'ProxyCommand=false',
      '--',
      'orca-shared-login'
    ])
  } finally {
    if (prevXdg === undefined) {
      delete process.env.XDG_RUNTIME_DIR
    } else {
      process.env.XDG_RUNTIME_DIR = prevXdg
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
