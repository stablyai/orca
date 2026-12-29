import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { resolveAgentTerminalCreateOptions } from './runtime-agent-terminal-startup'

vi.mock('../../agent-session/environment/structured-agent-shell-environment', () => ({
  resolveHostAgentBaseEnvironment: async () => ({})
}))

describe.skipIf(process.platform === 'win32')('Codex terminal host paths', () => {
  function fixture(agentEnv?: Record<string, string>) {
    const home = mkdtempSync(join(tmpdir(), 'host home '))
    onTestFinished(() => rmSync(home, { recursive: true, force: true }))
    mkdirSync(join(home, 'bin'))
    writeFileSync(join(home, 'bin', 'wrapper'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 })
    const workspace = {
      id: 'ws',
      path: home,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    }
    const plan = (command: string, recovery: boolean, prompt?: string) =>
      resolveAgentTerminalCreateOptions(
        workspace,
        {
          startupAgent: 'codex',
          ...(recovery ? { codexChatRecovery: true } : {}),
          startupPrompt: prompt
        },
        {
          store: partialRuntimeStore({
            getSettings: () => ({
              agentCmdOverrides: { codex: command },
              agentDefaultEnv: { codex: agentEnv ?? { HOME: home } },
              agentPermissionDefault: 'own'
            })
          }),
          hostIdentity: 'host',
          toSessionOptions: () => undefined
        }
      )
    const run = (line: string) =>
      execFileSync('/bin/sh', ['-c', line], { env: { HOME: home }, cwd: home, encoding: 'utf8' })
    return { home, plan, run }
  }

  it('normalizes quoted paths before a symlink can select a different executable or directory', async () => {
    const { home, plan, run } = fixture()
    mkdirSync(join(home, 'actual', 'leaf'), { recursive: true })
    symlinkSync('actual/leaf', join(home, 'link'))
    const launch = await plan(
      `"~/link/../bin/wrapper" --add-dir "~/link/../O'Neil Files" --profile "team one"`,
      true
    )
    expect(run(launch.command!)).toBe(`--add-dir\n${home}/O'Neil Files\n--profile\nteam one\n`)
  })

  it('uses the host home for an empty HOME even when USERPROFILE is set', async () => {
    const { home, plan, run } = fixture({ HOME: '', USERPROFILE: '/unused' })
    const launch = await plan(`"${home}/bin/wrapper" --add-dir "~/"`, true)
    expect(run(launch.command!)).toBe(`--add-dir\n${homedir()}\n`)
  })

  it('preserves shell expansion and the saved command for ordinary empty, inline and pasted prompts', async () => {
    const { home, plan, run } = fixture()
    const command = '~/bin/wrapper -C ~'
    for (const prompt of [undefined, 'hi', 'x'.repeat(16_500)]) {
      const launch = await plan(command, false, prompt)
      expect(launch.launchConfig?.agentCommand).toBe(command)
      expect(run(launch.command!)).toBe(`-C\n${home}\n${prompt === 'hi' ? '--\nhi\n' : ''}`)
    }
  })
})
