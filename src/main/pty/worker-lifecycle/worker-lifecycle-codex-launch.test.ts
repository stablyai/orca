import { runProcess } from '@orca/process-host'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import {
  quoteStartupArg,
  tokenizeStartupCommand
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveAgentLaunchCommand } from '../../../shared/agent-launch/startup/tui-agent-launch-command'
import {
  prepareWorkerLifecycleCodexLaunch,
  type WorkerLifecycleCodexLaunchInput
} from './worker-lifecycle-codex-launch'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function executable(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))
  chmodSync(path, 0o700)
}

function fixture(npm = false) {
  const directory = realpathSync(mkdtempSync('/var/tmp/orca-wl-'))
  directories.push(directory)
  const cwd = join(directory, 'project', 'child')
  const codexHome = join(directory, 'codex-home')
  const bin = join(directory, 'bin')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(codexHome)
  writeFileSync(join(directory, 'project', '.git'), 'gitdir: fixture\n')
  mkdirSync(bin)
  let nativePath = join(bin, 'codex')
  if (npm) {
    const packageRoot = join(directory, 'node_modules', '@openai', 'codex')
    const platformRoot = join(directory, 'node_modules', '@openai', `codex-darwin-${process.arch}`)
    const triple = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
    mkdirSync(join(packageRoot, 'bin'), { recursive: true })
    mkdirSync(platformRoot, { recursive: true })
    writeFileSync(
      join(packageRoot, 'package.json'),
      JSON.stringify({ name: '@openai/codex', bin: { codex: 'bin/codex.js' } })
    )
    writeFileSync(
      join(platformRoot, 'package.json'),
      JSON.stringify({ name: `@openai/codex-darwin-${process.arch}` })
    )
    const entry = join(packageRoot, 'bin', 'codex.js')
    writeFileSync(
      entry,
      '#!/usr/bin/env node\nfunction findCodexExecutable() {}\nconst binaryPath = findCodexExecutable();\n'
    )
    chmodSync(entry, 0o700)
    symlinkSync(entry, join(bin, 'codex'))
    nativePath = join(platformRoot, 'vendor', triple, 'bin', 'codex')
    executable(join(bin, 'node'))
  }
  executable(nativePath)
  const pin = {
    signedHelperPath: join(directory, "Orca's helper $fixed"),
    socketPath: join(directory, 's'),
    pid: 123,
    version: 456
  }
  executable(pin.signedHelperPath)
  writeFileSync(pin.socketPath, '')
  const input: WorkerLifecycleCodexLaunchInput = {
    command:
      'codex -a on-request -s workspace-write -c sandbox_workspace_write.network_access=false',
    shell: 'posix',
    env: { PATH: bin, CODEX_HOME: codexHome },
    cwd,
    executesOnThisHost: true,
    freshTerminal: true,
    customWrapper: false,
    custodyPaths: [pin.signedHelperPath],
    assertPolicySupported: async () => {}
  }
  return { directory, codexHome, nativePath, input, bin, pin }
}

describe.skipIf(process.platform !== 'darwin')('restricted Codex launch boundary', () => {
  it('admits the real terminal launch builder flags while retaining the explicit sandbox policy', async () => {
    const { input, pin } = fixture()
    const built = resolveAgentLaunchCommand({
      agent: 'codex',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix',
      agentArgs: input.command.slice('codex '.length),
      suppressStartupUpdatePrompt: true
    })
    if (!built.ok) {
      throw new Error('Standard launch command could not be constructed')
    }
    expect(built.command).toContain('check_for_update_on_startup=false')
    expect(built.command).toContain('disable_paste_burst=true')
    const prepared = await prepareWorkerLifecycleCodexLaunch({ ...input, command: built.command })
    const applied = tokenizeStartupCommand(await prepared.apply(pin), 'posix')
    const original = tokenizeStartupCommand(built.command, 'posix')
    expect(applied.ok && original.ok && applied.tokens.slice(7)).toEqual(
      original.ok && original.tokens.slice(1)
    )
  })
  it('adds a clean-env fixed client without changing the selected sandbox and approval arguments', async () => {
    const { input, nativePath, pin } = fixture()
    const prepared = await prepareWorkerLifecycleCodexLaunch(input)
    expect(prepared.codexNativePath).toBe(nativePath)
    expect(prepared.launcherPaths).toEqual([])
    const parsed = tokenizeStartupCommand(await prepared.apply(pin), 'posix')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      throw new Error('expected parseable command')
    }
    expect(parsed.tokens.slice(7)).toEqual([
      '-a',
      'on-request',
      '-s',
      'workspace-write',
      '-c',
      'sandbox_workspace_write.network_access=false'
    ])
    expect(parsed.tokens.slice(2, 6)).toEqual([
      'codex',
      '-c',
      "mcp_servers.orca_worker_lifecycle.command='/usr/bin/env'",
      '-c'
    ])
    expect(parseToml(parsed.tokens[6])).toEqual({
      mcp_servers: {
        orca_worker_lifecycle: {
          args: ['-i', pin.signedHelperPath, '--client', pin.socketPath, '123', '456']
        }
      }
    })
  })

  it('pins the probed Codex home after shell startup changes it', async () => {
    const { input, directory, pin } = fixture()
    const expectedHome = join(directory, '.codex')
    mkdirSync(expectedHome)
    input.env = { ...input.env, HOME: directory, CODEX_HOME: '', ORCA_CODEX_HOME: '' }
    const probedHomes: (string | undefined)[] = []
    input.assertPolicySupported = async ({ env }) => {
      probedHomes.push(env.CODEX_HOME)
    }
    const prepared = await prepareWorkerLifecycleCodexLaunch(input)
    const command = await prepared.apply(pin)
    const result = await runProcess({
      program: '/bin/zsh',
      args: [
        '-dfc',
        `codex() { printf '%s\\n%s\\n' "$CODEX_HOME" "$ORCA_CODEX_HOME"; }; export CODEX_HOME=/other ORCA_CODEX_HOME=/other; ${command}`
      ],
      cwd: input.cwd,
      timeoutMs: 2_000,
      maxOutputBytes: 4096
    })
    expect(result.code).toBe(0)
    expect(result.stdout.trim().split('\n')).toEqual([expectedHome, expectedHome])
    expect(probedHomes).toEqual([expectedHome, expectedHome])
  })

  it('keeps a positional initial prompt in the command but out of the policy probe', async () => {
    const { input, pin } = fixture()
    input.command += " 'Review this diff'"
    input.assertPolicySupported = async ({ probeArgs }) => {
      expect(probeArgs).not.toContain('Review this diff')
      expect(probeArgs.at(-1)).toBe('app-server')
    }
    const prepared = await prepareWorkerLifecycleCodexLaunch(input)
    const command = tokenizeStartupCommand(await prepared.apply(pin), 'posix')
    expect(command.ok && command.tokens.at(-1)).toBe('Review this diff')
  })

  it('resolves the standard platform npm image at vendor/triple/bin/codex and pins its Node launcher', async () => {
    const { input, nativePath, bin } = fixture(true)
    const prepared = await prepareWorkerLifecycleCodexLaunch(input)
    expect(prepared.codexNativePath).toBe(nativePath)
    expect(prepared.launcherPaths).toEqual([join(bin, 'node')])
  })

  it('keeps explicit tool approvals on the injected server while probing the unchanged base policy', async () => {
    const { input, pin } = fixture()
    const overrides = ['worker_done', 'heartbeat', 'check', 'ask', 'ask_resume', 'receipt'].map(
      (tool) => `mcp_servers.orca_worker_lifecycle.tools.${tool}.approval_mode="approve"`
    )
    const prefixes = ['-c ', '--config ', '-c', '--config=', '-c=', '-c ']
    const flags = overrides.map((value, index) => prefixes[index] + quoteStartupArg(value, 'posix'))
    const ordinary = 'mcp_servers.ordinary.command="/usr/bin/true"'
    const command = `${input.command} -c ${quoteStartupArg(ordinary, 'posix')} ${flags.join(' ')}`
    const probes: string[][] = []
    const prepared = await prepareWorkerLifecycleCodexLaunch({
      ...input,
      command,
      assertPolicySupported: async ({ probeArgs }) => {
        probes.push([...probeArgs])
      }
    })
    const applied = tokenizeStartupCommand(await prepared.apply(pin), 'posix')
    const original = tokenizeStartupCommand(command, 'posix')
    if (!applied.ok || !original.ok) {
      throw new Error('Expected parseable injected command')
    }
    expect(applied.tokens.slice(7)).toEqual(original.tokens.slice(1))
    expect(parseToml([applied.tokens[4], applied.tokens[6], ...overrides].join('\n'))).toEqual({
      mcp_servers: {
        orca_worker_lifecycle: {
          command: '/usr/bin/env',
          args: ['-i', pin.signedHelperPath, '--client', pin.socketPath, '123', '456'],
          tools: {
            worker_done: { approval_mode: 'approve' },
            heartbeat: { approval_mode: 'approve' },
            check: { approval_mode: 'approve' },
            ask: { approval_mode: 'approve' },
            ask_resume: { approval_mode: 'approve' },
            receipt: { approval_mode: 'approve' }
          }
        }
      }
    })
    expect(probes).toEqual(
      Array.from({ length: 2 }, () => [
        '-c',
        ordinary,
        '-c',
        'approval_policy="on-request"',
        '-c',
        'sandbox_mode="workspace-write"',
        '-c',
        'sandbox_workspace_write.network_access=false',
        '-c',
        'approvals_reviewer="user"',
        'app-server'
      ])
    )
  })

  it('refuses tool-approval duplicates, unknown leaves and server resets in either override order', async () => {
    const { input } = fixture()
    const root = 'mcp_servers.orca_worker_lifecycle'
    const approved = `${root}.tools.check.approval_mode="approve"`
    for (const unsafe of [
      approved,
      'mcp_servers={}',
      `${root}={}`,
      `${root}.tools={}`,
      `${root}.tools.check={}`,
      `${root}.command="other"`,
      `${root}.args=[]`,
      `${root}.url="http://other"`,
      `${root}.env={}`,
      `${root}.env_vars=[]`,
      `${root}.enabled=false`,
      `${root}.approval_mode="approve"`,
      `${root}.tools.other.approval_mode="approve"`,
      `${root}.tools.check.approval_policy="approve"`,
      `${root}.tools.check.enabled=true`,
      `${root}.tools.check.approval_mode="auto"`,
      `${root}.tools.check.approval_mode="prompt"`,
      `${root}.tools.check.approval_mode="writes"`,
      `${root}.tools.check.approval_mode=true`,
      `${root}.tools.check.approval_mode="approve" # extra`,
      'mcp_servers."orca_worker_lifecycle".tools.check.approval_mode="approve"'
    ]) {
      for (const values of [
        [approved, unsafe],
        [unsafe, approved]
      ]) {
        const command = `${input.command} ${values.map((value) => `-c ${quoteStartupArg(value, 'posix')}`).join(' ')}`
        await expect(prepareWorkerLifecycleCodexLaunch({ ...input, command })).rejects.toThrow()
      }
    }
  })

  it('rejects dynamic, reused, remote, wrapper and config-replacing invocations before injection', async () => {
    const { input } = fixture()
    for (const command of [
      'codex resume old',
      'codex --remote ssh://other',
      'codex -C /elsewhere',
      'codex -p other',
      'cd /tmp && codex',
      'wrapper -- codex',
      'codex --model $EXTRA_ARGS',
      'codex --model "$(echo other)"',
      'codex ;',
      'codex -c mcp_servers={}',
      'codex -cmcp_servers.orca_worker_lifecycle.enabled=false',
      'codex --config=mcp_servers.orca_worker_lifecycle.command=other'
    ]) {
      await expect(prepareWorkerLifecycleCodexLaunch({ ...input, command })).rejects.toThrow()
    }
    for (const change of [
      { freshTerminal: false },
      { executesOnThisHost: false },
      { customWrapper: true }
    ]) {
      await expect(prepareWorkerLifecycleCodexLaunch({ ...input, ...change })).rejects.toThrow()
    }
  })

  it('rejects disabled reserved names, invalid TOML and parent project collisions, including changes after preparation', async () => {
    const { input, codexHome, directory, pin } = fixture()
    const prepared = await prepareWorkerLifecycleCodexLaunch(input)
    const homeFile = join(codexHome, 'config.toml')
    writeFileSync(
      homeFile,
      '[mcp_servers.orca_worker_lifecycle.tools.check]\napproval_mode="approve"\n'
    )
    await expect(prepared.apply(pin)).rejects.toThrow('already defined')
    writeFileSync(homeFile, '[mcp_servers.orca_worker_lifecycle]\nenabled=false\n')
    await expect(prepared.apply(pin)).rejects.toThrow('already defined')
    writeFileSync(homeFile, '[malformed')
    await expect(prepareWorkerLifecycleCodexLaunch(input)).rejects.toThrow('cannot be checked')
    writeFileSync(homeFile, '')
    mkdirSync(join(directory, 'project', '.codex'))
    writeFileSync(
      join(directory, 'project', '.codex', 'config.toml'),
      '[mcp_servers.orca_worker_lifecycle]\ncommand="other"\n'
    )
    await expect(prepareWorkerLifecycleCodexLaunch(input)).rejects.toThrow('already defined')
  })

  it('rejects an arbitrary executable wrapper even when its command is named codex', async () => {
    const { input, bin } = fixture()
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexec other "$@"\n')
    await expect(prepareWorkerLifecycleCodexLaunch(input)).rejects.toThrow('plain Codex')
  })

  it('requires one explicit default sandbox policy and rejects additional root or permission carriers', async () => {
    const { input } = fixture()
    for (const suffix of [
      '--full-auto',
      '--add-dir /host',
      '--sandbox danger-full-access',
      '-a never',
      '-c sandbox_mode="workspace-write"',
      '-c sandbox_workspace_write.writable_roots=[]',
      '-c sandbox_workspace_write={}',
      '-c permissions.default="custom"',
      '-c approval_policy="never"',
      '--enable experimental_sandbox',
      '-c custom_policy=true',
      '-c disable_paste_burst={}',
      '-c check_for_update_on_startup=true'
    ]) {
      await expect(
        prepareWorkerLifecycleCodexLaunch({ ...input, command: `${input.command} ${suffix}` })
      ).rejects.toThrow()
    }
    for (const command of [
      'codex',
      'codex -a on-request -s workspace-write',
      input.command.replace('workspace-write', 'read-only'),
      input.command.replace('network_access=false', 'network_access=true')
    ]) {
      await expect(prepareWorkerLifecycleCodexLaunch({ ...input, command })).rejects.toThrow()
    }
  })

  it('rechecks known config policy and host custody at apply without changing either', async () => {
    const { input, codexHome, pin } = fixture()
    const prepared = await prepareWorkerLifecycleCodexLaunch(input)
    const config = join(codexHome, 'config.toml')
    for (const content of [
      '[sandbox_workspace_write]\nwritable_roots=["/host"]\n',
      '[permissions.custom]\nfilesystem="unrestricted"\n',
      'profile="other"\n',
      '[profiles.other]\nmodel="any"\n',
      'unknown_policy=true\n'
    ]) {
      writeFileSync(config, content)
      await expect(prepared.apply(pin)).rejects.toThrow()
    }
    writeFileSync(config, '[sandbox_workspace_write]\nwritable_roots=[]\nnetwork_access=false\n')
    await expect(prepared.apply(pin)).resolves.toContain('orca_worker_lifecycle')
    const writableHelper = join(input.cwd, 'helper')
    executable(writableHelper)
    await expect(prepared.apply({ ...pin, signedHelperPath: writableHelper })).rejects.toThrow(
      'writable roots'
    )
  })

  it('refuses unknown host policy evidence on both preparation and application', async () => {
    const { input, pin } = fixture()
    let supported = false
    const assertPolicySupported = async () => {
      if (!supported) {
        throw new Error('Policy evidence is unavailable')
      }
    }
    await expect(
      prepareWorkerLifecycleCodexLaunch({ ...input, assertPolicySupported })
    ).rejects.toThrow('Policy evidence')
    supported = true
    const prepared = await prepareWorkerLifecycleCodexLaunch({ ...input, assertPolicySupported })
    supported = false
    await expect(prepared.apply(pin)).rejects.toThrow('Policy evidence')
  })
})
