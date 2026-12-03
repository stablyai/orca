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

    await markFreehandWorkspaceTrusted(subDir, { FREEHAND_HOME: freehandHome }, freehandHome)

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
    await markFreehandWorkspaceTrusted(untrustedDir, { FREEHAND_HOME: freehandHome }, freehandHome)
    expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toEqual({
      projects: { [canonicalUntrusted]: 'untrusted' }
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
