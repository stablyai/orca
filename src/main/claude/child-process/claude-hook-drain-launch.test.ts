import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { rememberManagedAgentRelease } from '../../managed-agent-cli/managed-agent-cli-registry'
import { resolveStructuredAgentCommandAsync } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import * as providerExec from '../../provider-process/provider-exec-path'
import { installClaudeHookDrain } from '../hooks/posix-hook-drain'
import { claudeStreamLaunch } from '../structured/launch/claude-structured-spawn-options'
import { prepareClaudeChatEnv } from './claude-child-process-environment'

it.runIf(process.platform === 'linux')(
  'reserves the host drain for a managed Claude launched directly',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-claude-drain-launch-'))
    const command = join(home, 'claude')
    const source = join(home, 'provider-exec')
    const configPath = join(home, 'settings.json')
    const bundle = vi.spyOn(providerExec, 'resolveProviderExecPath').mockReturnValue(source)
    vi.stubEnv('HOME', home)
    rememberManagedAgentRelease('claude', home)
    try {
      await writeFile(command, '', { mode: 0o755 })
      await writeFile(source, '#!/bin/sh\nprintf "{}\\n"\n')
      await installClaudeHookDrain({
        agent: 'claude',
        state: 'installed',
        configPath,
        managedHooksPresent: true,
        detail: null
      })
      const launch = async (override?: string, stockConnection = true) => {
        const invocation = await resolveStructuredAgentCommandAsync(
          'claude',
          { agentCmdOverrides: { claude: override } },
          { pathEnv: home, homePath: home }
        )
        return claudeStreamLaunch(
          {
            ...invocation,
            pathToClaudeCodeExecutable: invocation.command,
            cwd: home,
            options: {},
            claudeConfigDir: home,
            env: { HOME: home, ORCA_CLAUDE_HOOK_HOST: 'stale' }
          },
          stockConnection
        )
      }
      const stock = await launch()
      const explicit = await launch(command)
      expect(explicit.pathToClaudeCodeExecutable).toBe(stock.pathToClaudeCodeExecutable)
      expect(explicit.env?.ORCA_CLAUDE_HOOK_HOST).toBe('')
      const selected = await prepareClaudeChatEnv(stock, true)
      assert(selected.verifiedDrain)
      for (const request of [
        explicit,
        await launch('claude'),
        await launch(undefined, false),
        { ...stock, prefixArgs: ['run'] },
        { ...stock, pathToClaudeCodeExecutable: join(home, 'wrapper') }
      ]) {
        expect((await prepareClaudeChatEnv(request, true)).verifiedDrain).toBeUndefined()
      }
      expect((await prepareClaudeChatEnv(stock, false)).verifiedDrain).toBeUndefined()
    } finally {
      rememberManagedAgentRelease('claude', null)
      bundle.mockRestore()
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }
)
