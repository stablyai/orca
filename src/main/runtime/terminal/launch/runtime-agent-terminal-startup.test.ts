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
    symlinkSync('wrapper', join(home, 'bin', 'codex'))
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

  it('expands only bare home operands of Codex directory options during recovery', async () => {
    const { home, plan, run } = fixture()
    const launch = await plan(
      String.raw`~/bin/codex -C ~ --cd "~" -C '~' --cd \~ --cd ~ --profile ~ -- -C ~`,
      true
    )
    expect(run(launch.command!)).toBe(
      `-C\n${home}\n--cd\n~\n-C\n~\n--cd\n~\n--cd\n${home}\n--profile\n~\n--\n-C\n~\n`
    )
    for (const [flag, dir] of [
      ['--yolo', '-C'],
      ['--not-so-yolo', '--cd']
    ]) {
      const alias = await plan(`~/bin/codex ${flag} ${dir} ~ --`, true)
      expect(run(alias.command!)).toBe(`${flag}\n${dir}\n${home}\n--\n`)
    }
    for (const prefix of ['--profile', '--effort', 'exec']) {
      const value = await plan(`~/bin/codex ${prefix} "-C" ~ --`, true)
      expect(run(value.command!)).toBe(`${prefix}\n-C\n~\n--\n`)
    }
  })

  it('distinguishes Codex directory options from wrapper arguments', async () => {
    const { home, plan, run } = fixture()
    symlinkSync('wrapper', join(home, 'bin', 'node'))
    for (const prefix of ['/usr/bin/env -u FOO', '/usr/bin/env --', '/bin/sh']) {
      const script = await plan(`${prefix} ~/bin/codex --cd ~`, true)
      expect(run(script.command!)).toBe(`--cd\n${home}\n`)
    }
    const node = await plan('~/bin/node -C ~ codex.js -C ~', true)
    expect(run(node.command!)).toBe(`-C\n~\ncodex.js\n-C\n${home}\n`)
    const opaque = await plan('~/bin/wrapper -C ~', true)
    expect(run(opaque.command!)).toBe('-C\n~\n')
    writeFileSync(join(home, 'probe'), 'exec ./bin/codex --profile "$@"\n')
    const shell = await plan("/bin/sh -c '. ./probe' -C ~", true)
    expect(run(shell.command!)).toBe('--profile\n~\n')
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
