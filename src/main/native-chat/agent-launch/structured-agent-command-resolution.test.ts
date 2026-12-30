import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const fsStatTargets: string[] = vi.hoisted(() => [])

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises')
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      fsStatTargets.push(String(args[0]))
      return actual.stat(...args)
    }
  }
})

import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { providerDiagnosticOf } from '#shared/agent-session/failures/agent-session-failure'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { resolveAcpLaunchInvocation } from '../../acp/launch/acp-structured-launch-resolution'
import {
  claudeChildEnv,
  resolveClaudeChildEnvSources
} from '../../claude/structured/launch/claude-structured-child-env'
import { resolveCodexStructuredInvocation } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { resolveMuseMspInvocation } from '../../muse/msp/msp-launch'
import { resolvePiRpcInvocation } from '../../pi/rpc/launch/rpc-launch-resolution'
import { resolveZcodeRuntime } from '../../zcode/structured/launch/zcode-runtime-resolution'
import { isAgentSessionPreSpawnError } from '../agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  resolveStructuredAgentCommand,
  resolveStructuredAgentCommandAsync
} from './structured-agent-command-resolution'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-structured-cmd-'))
  tempDirs.push(dir)
  return dir
}

function writeExecutable(dir: string, name: string): string {
  const filename = process.platform === 'win32' ? `${name}.cmd` : name
  const filePath = join(dir, filename)
  writeFileSync(filePath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o755)
  }
  return filePath
}

afterEach(() => {
  vi.unstubAllEnvs()
  fsStatTargets.length = 0
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('resolveStructuredAgentCommandAsync', () => {
  it('drops a full access flag from the Command setting while a team blocks it', async () => {
    const binDir = createTempDir()
    writeExecutable(binDir, 'claude')
    const settings = {
      agentCmdOverrides: { claude: 'claude --dangerously-skip-permissions --model opus' }
    }
    const options = { pathEnv: binDir }
    const prefixes = async () => [
      resolveStructuredAgentCommand('claude', settings, options).prefixArgs,
      (await resolveStructuredAgentCommandAsync('claude', settings, options)).prefixArgs
    ]
    const typed = ['--dangerously-skip-permissions', '--model', 'opus']
    expect(await prefixes()).toEqual([typed, typed])
    setAgentFullAccessPolicy(() => true)
    onTestFinished(() => setAgentFullAccessPolicy(() => false))
    expect(await prefixes()).toEqual([
      ['--model', 'opus'],
      ['--model', 'opus']
    ])
  })

  it('skips shell alias probing on the fast path when the executable already exists on PATH', async () => {
    const binDir = createTempDir()
    const zdotdir = createTempDir()
    const markerPath = join(zdotdir, 'shell-probed')
    const opencodePath = writeExecutable(binDir, 'opencode')
    writeFileSync(join(zdotdir, '.zshrc'), `touch "${markerPath}"\nalias opencode="false"\n`)
    vi.stubEnv('SHELL', '/bin/zsh')
    vi.stubEnv('ZDOTDIR', zdotdir)

    const resolved = await resolveStructuredAgentCommandAsync(
      'opencode',
      { agentCmdOverrides: { opencode: 'opencode --model sonnet' } },
      { pathEnv: binDir, homePath: zdotdir }
    )
    expect(resolved).toEqual({
      command: opencodePath,
      prefixArgs: ['--model', 'sonnet'],
      configuredProgram: 'opencode'
    })
    expect(existsSync(markerPath)).toBe(false)
  })

  it('never probes POSIX shell aliases on win32 and preserves the not-found refusal', async () => {
    let caught: unknown
    try {
      await resolveStructuredAgentCommandAsync(
        'opencode',
        { agentCmdOverrides: { opencode: 'oc' } },
        { pathEnv: createTempDir(), platform: 'win32' }
      )
    } catch (error) {
      caught = error
    }
    expect(isAgentSessionPreSpawnError(caught)).toBe(true)
    if (isAgentSessionPreSpawnError(caught)) {
      expect(caught.reason).toBe('agentCommandNotRunnable')
    }
    expect(providerDiagnosticOf(caught)?.text).toBe("'oc' isn't a program Orca can find")
  })

  const itPosix = process.platform === 'win32' ? it.skip : it

  itPosix(
    'resolves a POSIX shell alias with proxy env vars and prepended args for OpenCode, Codex, Claude, Pi, Muse, and ZCode',
    async () => {
      if (!existsSync('/bin/zsh')) {
        return
      }
      const binDir = createTempDir()
      const zdotdir = createTempDir()
      const opencodeBin = writeExecutable(binDir, 'opencode')
      const claudeBin = writeExecutable(binDir, 'claude')
      const codexBin = writeExecutable(binDir, 'codex')
      const piBin = writeExecutable(binDir, 'pi')
      const museBin = writeExecutable(binDir, 'muse')
      const zcodeBin = writeExecutable(binDir, 'zcode')

      writeFileSync(
        join(zdotdir, '.zshrc'),
        [
          "alias oc='HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 opencode --port 4096 --standalone'",
          "alias cc='HTTPS_PROXY=http://127.0.0.1:7890 claude --dangerously-skip-permissions --model opus'",
          "alias cx='HTTPS_PROXY=http://127.0.0.1:7890 codex --profile proxy'",
          "alias mypi='HTTPS_PROXY=http://127.0.0.1:7890 pi --verbose'",
          "alias mymuse='HTTPS_PROXY=http://127.0.0.1:7890 muse --debug'",
          "alias myzc='HTTPS_PROXY=http://127.0.0.1:7890 zcode --trace'"
        ].join('\n')
      )
      vi.stubEnv('SHELL', '/bin/zsh')
      vi.stubEnv('ZDOTDIR', zdotdir)
      vi.stubEnv('HOME', zdotdir)

      // Direct command resolution
      const direct = await resolveStructuredAgentCommandAsync(
        'opencode',
        { agentCmdOverrides: { opencode: 'oc --log-level debug' } },
        { pathEnv: binDir, homePath: zdotdir }
      )
      expect(direct).toEqual({
        command: opencodeBin,
        prefixArgs: ['--port', '4096', '--standalone', '--log-level', 'debug'],
        configuredProgram: 'opencode',
        envOverrides: {
          HTTPS_PROXY: 'http://127.0.0.1:7890',
          HTTP_PROXY: 'http://127.0.0.1:7890'
        }
      })

      // Team full-access policy also applies to flags coming from an alias.
      setAgentFullAccessPolicy(() => true)
      onTestFinished(() => setAgentFullAccessPolicy(() => false))
      const policyFiltered = await resolveStructuredAgentCommandAsync(
        'claude',
        { agentCmdOverrides: { claude: 'cc' } },
        { pathEnv: binDir, homePath: zdotdir }
      )
      expect(policyFiltered.command).toBe(claudeBin)
      expect(policyFiltered.prefixArgs).toEqual(['--model', 'opus'])
      expect(policyFiltered.envOverrides).toEqual({ HTTPS_PROXY: 'http://127.0.0.1:7890' })

      // OpenCode ACP launch & model catalog path (strips --standalone, merges proxy env, preserves OPENCODE_CLIENT)
      const openCodeSpec = acpLaunchSpecFor('opencode')!
      const acpInvocation = await resolveAcpLaunchInvocation(
        openCodeSpec,
        { kind: 'opencode', locator: { kind: 'unmanaged' } },
        {
          resolveEnvironment: async () => ({ PATH: binDir, HOME: zdotdir }),
          resolveCommandSettings: () => ({ agentCmdOverrides: { opencode: 'oc' } }),
          dataDirectory: zdotdir
        }
      )
      expect(acpInvocation.command).toBe(opencodeBin)
      expect(acpInvocation.prefixArgs).toEqual(['--port', '4096'])
      expect(acpInvocation.env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
      expect(acpInvocation.env.HTTP_PROXY).toBe('http://127.0.0.1:7890')
      expect(acpInvocation.env.OPENCODE_CLIENT).toBe('acp')

      // Codex launch & model catalog path
      const codexInvocation = await resolveCodexStructuredInvocation({
        resolveEnvironment: async () => ({ PATH: binDir, HOME: zdotdir }),
        resolveCommand: (options) =>
          resolveStructuredAgentCommandAsync(
            'codex',
            { agentCmdOverrides: { codex: 'cx' } },
            options
          )
      })
      expect(codexInvocation.command).toBe(codexBin)
      expect(codexInvocation.prefixArgs).toEqual(['--profile', 'proxy'])
      expect(codexInvocation.environment?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')

      // Claude launch & model catalog path
      const claudeSources = await resolveClaudeChildEnvSources({
        resolveInheritedEnv: async () => ({ PATH: binDir, HOME: zdotdir }),
        resolveCommand: (options) =>
          resolveStructuredAgentCommandAsync(
            'claude',
            { agentCmdOverrides: { claude: 'cc' } },
            options
          )
      })
      expect(claudeSources.command).toBe(claudeBin)
      expect(claudeSources.overlay?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
      expect(claudeChildEnv(claudeSources, undefined, { runtimeOnPath: false }).HTTPS_PROXY).toBe(
        'http://127.0.0.1:7890'
      )

      // Pi launch & model catalog path
      const piInvocation = await resolvePiRpcInvocation({
        accountDir: join(zdotdir, '.pi'),
        resolveEnvironment: async () => ({ PATH: binDir, HOME: zdotdir }),
        commandSettings: { agentCmdOverrides: { pi: 'mypi' } }
      })
      expect(piInvocation.command).toBe(piBin)
      expect(piInvocation.prefixArgs).toEqual(['--verbose'])
      expect(piInvocation.env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
      expect(piInvocation.env.PI_CODING_AGENT_DIR).toBe(join(zdotdir, '.pi'))

      // Muse launch & model catalog path
      const museInvocation = await resolveMuseMspInvocation({
        accountDir: join(zdotdir, '.muse'),
        resolveEnvironment: async () => ({ PATH: binDir, HOME: zdotdir }),
        commandSettings: { agentCmdOverrides: { muse: 'mymuse' } }
      })
      expect(museInvocation.command).toBe(museBin)
      expect(museInvocation.prefixArgs).toEqual(['--debug'])
      expect(museInvocation.env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
      expect(museInvocation.env.XDG_DATA_HOME).toBe(join(zdotdir, '.muse'))
      expect(museInvocation.env.MUSE_NO_AUTO_UPDATE).toBe('1')

      // ZCode launch & model catalog path
      const zcodeRuntime = await resolveZcodeRuntime(
        { PATH: binDir, HOME: zdotdir },
        { agentCmdOverrides: { zcode: 'myzc' } }
      )
      expect(zcodeRuntime.command).toBe(zcodeBin)
      expect(zcodeRuntime.prefixArgs).toEqual(['--trace'])
      expect(zcodeRuntime.extraEnv).toEqual({ HTTPS_PROXY: 'http://127.0.0.1:7890' })
    }
  )

  itPosix(
    'surfaces clear agentCommandNotRunnable diagnostics for broken, unsupported, and unknown aliases',
    async () => {
      if (!existsSync('/bin/zsh')) {
        return
      }
      const binDir = createTempDir()
      const zdotdir = createTempDir()
      writeFileSync(
        join(zdotdir, '.zshrc'),
        [
          "alias broken_oc='HTTPS_PROXY=http://127.0.0.1:7890 /nonexistent/opencode'",
          "alias piped_oc='opencode | tee /tmp/out.log'"
        ].join('\n')
      )
      vi.stubEnv('SHELL', '/bin/zsh')
      vi.stubEnv('ZDOTDIR', zdotdir)
      vi.stubEnv('HOME', zdotdir)

      const expectRefusal = async (cmd: string, expectedDiagnostic: string) => {
        let caught: unknown
        try {
          await resolveStructuredAgentCommandAsync(
            'opencode',
            { agentCmdOverrides: { opencode: cmd } },
            { pathEnv: binDir, homePath: zdotdir }
          )
        } catch (error) {
          caught = error
        }
        expect(isAgentSessionPreSpawnError(caught)).toBe(true)
        if (isAgentSessionPreSpawnError(caught)) {
          expect(caught.reason).toBe('agentCommandNotRunnable')
        }
        expect(providerDiagnosticOf(caught)?.text).toBe(expectedDiagnostic)
      }

      await expectRefusal(
        'broken_oc',
        "Shell alias 'broken_oc' points to '/nonexistent/opencode', which isn't a program Orca can find"
      )
      await expectRefusal(
        'piped_oc',
        "Shell alias 'piped_oc' uses shell syntax Orca cannot run directly"
      )
      await expectRefusal('missing_cmd', "'missing_cmd' isn't a program Orca can find")
    }
  )
})
