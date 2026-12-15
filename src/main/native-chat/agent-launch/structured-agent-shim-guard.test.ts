import { execFile } from 'node:child_process'
import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearVersionManagerShimCache } from '../../../shared/shell/command-resolution/version-manager-shims'
import { resolveAgainAfterRefreshOnMissingProgram } from './structured-agent-command-resolution'
import { detectLocalManagedAgentCliPresence } from '../../agent-hooks/installation/local-agent-cli-presence'
import {
  buildRelayShCommandLookupScript,
  mergeRelayLoginEnv,
  parseRelayLoginEnv
} from '../../../wsl-guest/commands/relay-command-env'

const execFileAsync = promisify(execFile)

const tempDirs: string[] = []
const makeTempDir = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-shim-guard-test-'))
  tempDirs.push(dir)
  return dir
}
const writeExec = async (filePath: string, content = '#!/bin/sh\nexit 0\n') => {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, content, 'utf8')
  await chmod(filePath, 0o755)
}

afterEach(async () => {
  clearVersionManagerShimCache()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('structured-agent-shim-guard', () => {
  it('refuses stock inactive shims as cliMissing, overrides as agentCommandNotRunnable, and preserves kept-running relays', async () => {
    const home = await makeTempDir()
    const binDir = path.join(home, 'bin')
    const miseDir = path.join(home, '.local', 'share', 'mise', 'shims')
    const fakeMise = path.join(binDir, 'mise')
    const inactiveShim = path.join(miseDir, 'grok')
    await writeExec(
      fakeMise,
      '#!/bin/sh\nif [ "$1" = "settings" ]; then echo false; exit 0; fi\nif [ "$1" = "bin-paths" ]; then echo codex; exit 0; fi\nexit 1\n'
    )
    await mkdir(miseDir, { recursive: true })
    await symlink(fakeMise, inactiveShim)
    const env = { HOME: home, PATH: `${miseDir}:${binDir}` }

    await expect(
      resolveAgainAfterRefreshOnMissingProgram(
        async () => ({ command: inactiveShim, env }),
        undefined,
        { env: (r) => r.env, cwd: () => home, agent: 'grok' }
      )
    ).rejects.toMatchObject({ reason: 'cliMissing' })

    await expect(
      resolveAgainAfterRefreshOnMissingProgram(
        async () => ({ command: inactiveShim, configuredProgram: 'grok', env }),
        undefined,
        { env: (r) => r.env, cwd: () => home, agent: 'grok' }
      )
    ).rejects.toMatchObject({ reason: 'agentCommandNotRunnable' })

    const kept = await resolveAgainAfterRefreshOnMissingProgram(
      async () => ({ command: inactiveShim, kept: 'running', env }),
      undefined,
      { env: (r) => r.env, cwd: () => home, agent: 'grok' }
    )
    expect(kept.command).toBe(inactiveShim)
    // Downgrades to reattach-only so a dead relay never spawns the inactive shim.
    expect(kept.kept).toBe('only')

    // Falls through past an inactive shim to a real binary later on PATH (omarchy case).
    const localBin = path.join(home, '.local', 'bin')
    const realClaude = path.join(localBin, 'claude')
    const claudeShim = path.join(miseDir, 'claude')
    await symlink(fakeMise, claudeShim)
    await writeExec(realClaude)
    const envWithFallback = { HOME: home, PATH: `${miseDir}:${binDir}:${localBin}` }
    const launched = await resolveAgainAfterRefreshOnMissingProgram(
      async () => ({ command: claudeShim, env: envWithFallback }),
      undefined,
      { env: (r) => r.env, cwd: () => home, agent: 'claude' }
    )
    expect(launched.command).toBe(realClaude)

    // Hook presence also falls through past an inactive shim to the real binary later on PATH.
    // Hook detection reads process.env, so a developer's mise fallback setting must not leak in.
    vi.stubEnv('MISE_SHIMS_FALLBACK_TO_INSTALLED', 'false')
    try {
      const hookPresence = await detectLocalManagedAgentCliPresence(
        [{ agent: 'claude', executableCandidates: ['claude'], tuiAgent: 'claude' }],
        {},
        { pathEnv: envWithFallback.PATH, homeDir: home, shouldHydrateShellPath: false }
      )
      expect(hookPresence.claude).toEqual({ state: 'found', executablePath: realClaude })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('clears shim cache before retrying after refreshAfterMiss and parses relay login env', async () => {
    const home = await makeTempDir()
    const binDir = path.join(home, 'bin')
    const miseDir = path.join(home, '.local', 'share', 'mise', 'shims')
    const stateFile = path.join(home, 'active.txt')
    const fakeMise = path.join(binDir, 'mise')
    const shim = path.join(miseDir, 'grok')
    await writeFile(stateFile, 'codex\n', 'utf8')
    await writeExec(
      fakeMise,
      `#!/bin/sh\nif [ "$1" = "settings" ]; then echo false; exit 0; fi\nif [ "$1" = "bin-paths" ]; then /bin/cat "${stateFile}"; exit 0; fi\nexit 1\n`
    )
    await mkdir(miseDir, { recursive: true })
    await symlink(fakeMise, shim)
    const env = { HOME: home, PATH: `${miseDir}:${binDir}` }

    const resolved = await resolveAgainAfterRefreshOnMissingProgram(
      async () => ({ command: shim, env }),
      async () => {
        await writeFile(stateFile, 'codex\ngrok\n', 'utf8')
      },
      { env: (r) => r.env, cwd: () => home, agent: 'grok' }
    )
    expect(resolved.command).toBe(shim)

    // Execute generated POSIX lookup script with PYENV unset; must exit 0 and whitelist parsed env.
    const script = buildRelayShCommandLookupScript(
      'grok',
      '__ORCA_AGENT_PATH__',
      '__ORCA_AGENT_ENV__'
    )
    const { stdout } = await execFileAsync('/bin/sh', ['-c', script], {
      encoding: 'utf-8',
      env: {
        PATH: `${miseDir}:/usr/bin:/bin`,
        HOME: home,
        MISE_NODE_VERSION: '22'
      }
    })
    expect(stdout).toContain(`__ORCA_AGENT_PATH__${shim}`)
    const parsed = parseRelayLoginEnv(
      `${stdout}\n__ORCA_AGENT_ENV__LD_PRELOAD=/tmp/evil.so\n__ORCA_AGENT_ENV__NODE_OPTIONS=--inspect\n`,
      '__ORCA_AGENT_ENV__'
    )
    expect(parsed).toEqual({
      PATH: `${miseDir}:/usr/bin:/bin`,
      HOME: home,
      MISE_NODE_VERSION: '22'
    })
    const merged = mergeRelayLoginEnv(
      { PATH: '/usr/bin', HOME: home, MISE_SHIMS_FALLBACK_TO_INSTALLED: 'true' },
      parsed
    )
    expect(merged.MISE_SHIMS_FALLBACK_TO_INSTALLED).toBeUndefined()
    expect(merged.MISE_NODE_VERSION).toBe('22')
  })
})
