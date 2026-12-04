import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runProcessSync } from '@orca/process-host'
import { parseFreehandModels } from '../../shared/source-control/ai/generation/commit-message-agent-spec-freehand'
import { planCommitMessageGeneration } from '../../shared/source-control/ai/generation/commit-message-plan'
import { prepareSourceControlReadOnlyPlan } from '../text-generation/policies/source-control-read-only-policy'
import {
  applyFreehandManagedHooks,
  inspectFreehandHooks,
  removeFreehandManagedHooks
} from './hook-config'
import { FREEHAND_HOOK_EVENTS, getFreehandRemoteManagedCommand } from './hook-settings'
import { buildFreehandManagedScript } from './hook-service'
import { markFreehandWorkspaceTrusted } from './workspace-trust'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Freehand managed hook config round-trip', () => {
  const managed = "'/Users/me/.orca/agent-hooks/freehand-hook.sh'"
  const isManaged = (cmd: string) => cmd.includes('freehand-hook.sh')

  it('quotes remote shell hook paths containing spaces and single quotes', () => {
    expect(getFreehandRemoteManagedCommand("/home/o'brien/my dir/freehand-hook.sh")).toBe(
      "'/home/o'\\''brien/my dir/freehand-hook.sh'"
    )
  })

  it('preserves user string, object, and array hooks and unrelated settings across install/remove', () => {
    const original: Record<string, unknown> = {
      provider: 'openai-responses',
      model: 'gpt-6.1-sol',
      projects: { '/repo': 'trusted' },
      hooks: {
        pre_bash: '~/.freehand/hooks/policy.sh',
        post_bash: { command: '~/.freehand/hooks/audit.sh', timeout_s: 10 },
        post_turn: ['~/.freehand/hooks/notify.sh', "'/old/path/agent-hooks/freehand-hook.sh'"]
      }
    }

    const applied = applyFreehandManagedHooks(original, FREEHAND_HOOK_EVENTS, managed, isManaged)
    expect(applied.changed).toBe(true)
    expect(applied.config).toMatchObject({
      provider: 'openai-responses',
      projects: { '/repo': 'trusted' },
      hooks: {
        on_session_start: [managed],
        pre_bash: ['~/.freehand/hooks/policy.sh', managed],
        post_bash: [{ command: '~/.freehand/hooks/audit.sh', timeout_s: 10 }, managed],
        post_turn: ['~/.freehand/hooks/notify.sh', managed]
      }
    })

    const inspected = inspectFreehandHooks(applied.config, FREEHAND_HOOK_EVENTS, managed, isManaged)
    expect(inspected.managedCount).toBe(FREEHAND_HOOK_EVENTS.length)
    expect(inspected.missing).toEqual([])
    expect(inspected.outdated).toEqual([])

    const idempotent = applyFreehandManagedHooks(
      applied.config,
      FREEHAND_HOOK_EVENTS,
      managed,
      isManaged
    )
    expect(idempotent.changed).toBe(false)

    const removed = removeFreehandManagedHooks(applied.config, isManaged)
    expect(removed.changed).toBe(true)
    expect(removed.config.hooks).toEqual({
      pre_bash: ['~/.freehand/hooks/policy.sh'],
      post_bash: [{ command: '~/.freehand/hooks/audit.sh', timeout_s: 10 }],
      post_turn: ['~/.freehand/hooks/notify.sh']
    })
  })

  it('drops empty hooks object on remove when no user hooks exist', () => {
    const applied = applyFreehandManagedHooks(
      { model: 'gpt-6.1-sol' },
      FREEHAND_HOOK_EVENTS,
      managed,
      isManaged
    )
    const removed = removeFreehandManagedHooks(applied.config, isManaged)
    expect(removed.changed).toBe(true)
    expect(removed.config).toEqual({ model: 'gpt-6.1-sol' })
    expect('hooks' in removed.config).toBe(false)
  })
})

describe('markFreehandWorkspaceTrusted', () => {
  it('trusts git repository root under FREEHAND_HOME without clobbering existing config or explicit untrusted', async () => {
    const fakeHome = makeTempDir('orca-freehand-userhome-')
    const freehandHome = makeTempDir('orca-freehand-home-')
    const repoDir = makeTempDir('orca-freehand-repo-')
    const subDir = join(repoDir, 'packages', 'app')
    mkdirSync(subDir, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repoDir })

    const configPath = join(freehandHome, 'config.json')
    writeFileSync(
      configPath,
      `${JSON.stringify({ provider: 'anthropic', model: 'claude-opus-5-5' }, null, 2)}\n`
    )

    await markFreehandWorkspaceTrusted(subDir, { FREEHAND_HOME: freehandHome }, fakeHome, [
      fakeHome
    ])

    const canonicalRepo = realpathSync.native(repoDir)
    expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toMatchObject({
      provider: 'anthropic',
      projects: { [canonicalRepo]: 'trusted' }
    })

    // Explicit user untrusted decision must be preserved.
    const untrustedDir = makeTempDir('orca-freehand-untrusted-')
    const canonicalUntrusted = realpathSync.native(untrustedDir)
    writeFileSync(
      configPath,
      `${JSON.stringify({ projects: { [canonicalUntrusted]: 'untrusted' } }, null, 2)}\n`
    )
    await markFreehandWorkspaceTrusted(untrustedDir, { FREEHAND_HOME: freehandHome }, fakeHome, [
      fakeHome
    ])
    expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toEqual({
      projects: { [canonicalUntrusted]: 'untrusted' }
    })
  })

  it('refuses to pre-trust a subdirectory whose resolved git root is the user home directory', async () => {
    const fakeHome = makeTempDir('orca-freehand-git-home-')
    const freehandHome = join(fakeHome, '.freehand')
    const nestedApp = join(fakeHome, 'projects', 'app')
    mkdirSync(nestedApp, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: fakeHome })

    await markFreehandWorkspaceTrusted(nestedApp, { FREEHAND_HOME: freehandHome }, fakeHome, [
      fakeHome
    ])

    expect(existsSync(join(freehandHome, 'config.json'))).toBe(false)
  })

  it('preserves concurrent trust grants for multiple workspaces without dropping entries', async () => {
    const fakeHome = makeTempDir('orca-freehand-conc-home-')
    const freehandHome = makeTempDir('orca-freehand-conc-cfg-')
    const ws1 = makeTempDir('orca-freehand-conc-ws1-')
    const ws2 = makeTempDir('orca-freehand-conc-ws2-')
    const configPath = join(freehandHome, 'config.json')
    writeFileSync(
      configPath,
      `${JSON.stringify({ hooks: { post_turn: ['~/.freehand/hooks/user.sh'] } }, null, 2)}\n`
    )

    await Promise.all([
      markFreehandWorkspaceTrusted(ws1, { FREEHAND_HOME: freehandHome }, fakeHome, [fakeHome]),
      markFreehandWorkspaceTrusted(ws2, { FREEHAND_HOME: freehandHome }, fakeHome, [fakeHome])
    ])

    const saved = JSON.parse(readFileSync(configPath, 'utf-8'))
    expect(saved.hooks).toEqual({ post_turn: ['~/.freehand/hooks/user.sh'] })
    expect(saved.projects).toMatchObject({
      [realpathSync.native(ws1)]: 'trusted',
      [realpathSync.native(ws2)]: 'trusted'
    })
  })

  it.skipIf(process.platform === 'win32')(
    'generated POSIX hook script exits 0 silently outside Orca panes',
    () => {
      const home = makeTempDir('orca-freehand-script-')
      const scriptPath = join(home, 'test-freehand-hook.sh')
      writeFileSync(scriptPath, buildFreehandManagedScript('posix'), { mode: 0o755 })
      expect(existsSync(scriptPath)).toBe(true)
      const res = runProcessSync({
        program: '/bin/sh',
        args: [scriptPath],
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
        input: JSON.stringify({
          event: 'pre_bash',
          session: '20261203-130259-972b6d',
          command: 'ls'
        }),
        timeoutMs: 3_000
      })
      expect(res.code).toBe(0)
    }
  )
})

describe('Freehand text generation policy and model parsing', () => {
  it('parses bare slugs and display-named rows from freehand models output', () => {
    expect(
      parseFreehandModels(
        [
          'gpt-6.1-sol',
          'claude-opus-5-5  (Claude Opus 5.5)',
          'anthropic/claude-opus-5.5  (Claude Opus 5.5 (OpenRouter))',
          'gpt-6.1-sol',
          ''
        ].join('\n')
      )
    ).toEqual([
      { id: 'gpt-6.1-sol', label: 'GPT 6.1 Sol' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5 (OpenRouter)' }
    ])
  })

  it('refuses tool-free Freehand runs such as dictation cleanup', async () => {
    const planned = planCommitMessageGeneration(
      { agentId: 'freehand', model: 'default', toolFree: true },
      'clean this transcript'
    )
    expect(planned.ok).toBe(true)
    if (!planned.ok) {
      return
    }
    const outcome = prepareSourceControlReadOnlyPlan({
      agentId: 'freehand',
      operation: 'dictation-cleanup',
      plan: planned.plan,
      target: { kind: 'local', cwd: tmpdir() },
      signal: new AbortController().signal,
      spawnAgent: () => {
        throw new Error('unexpected spawn')
      }
    })
    await expect(outcome.result).rejects.toThrow('The agent cannot apply the text task tool policy')
  })
})
