import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { buildCodexHookCommand } from '../../codex/hooks/definitions/codex-hook-command-form'
import {
  computeOrcaCodexHookHashes,
  getManagedScriptPath
} from '../../codex/hooks/definitions/codex-hook-definition'
import { getRealHomeHookKeySourcePaths } from '../../codex/hooks/reconciliation/codex-real-home-hooks-json'
import { POSIX_HOOK_ASYNC_FLAG } from './commands/posix-hook-command'
import { wrapRuntimeHomeHookCommand } from './commands/runtime-home-hook-command'
import { wrapWindowsGuardedBatchHookCommand } from './commands/windows-guarded-cmd-hook-command'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookAccountPaths
} from './local-agent-hook-footprint'

const roots: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function fixture(): LocalAgentHookAccountPaths {
  const root = mkdtempSync(join(tmpdir(), 'orca-hook-footprint-'))
  roots.push(root)
  const userHome = join(root, 'home')
  vi.stubEnv('HOME', userHome)
  vi.stubEnv('USERPROFILE', userHome)
  vi.stubEnv('APPDATA', join(userHome, 'AppData', 'Roaming'))
  vi.stubEnv('LOCALAPPDATA', join(userHome, 'AppData', 'Local'))
  vi.stubEnv('HERMES_HOME', join(userHome, '.hermes'))
  vi.stubEnv('GROK_HOME', join(userHome, '.grok'))
  vi.stubEnv('COPILOT_HOME', join(userHome, '.copilot'))
  vi.stubEnv('KIMI_CODE_HOME', join(userHome, '.kimi-code'))
  vi.stubEnv('KIRO_HOME', join(userHome, '.kiro'))
  vi.stubEnv('DSH_HOME', join(userHome, '.dsh'))
  vi.stubEnv('JCODE_HOME', join(userHome, '.jcode'))
  vi.stubEnv('QWEN_HOME', undefined)
  vi.stubEnv('FACTORY_HOME_OVERRIDE', undefined)
  vi.stubEnv('XDG_CONFIG_HOME', join(userHome, '.config'))
  vi.stubEnv('ZCODE_CLI_SETTINGS_FILE', undefined)
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'profile'))
  return {
    userHome,
    dataRoot: join(root, 'profile'),
    claudeHomes: [],
    codexHomes: [],
    observedClaudeConfigDirsPath: join(root, 'profile', 'claude-observed-config-dirs.json')
  }
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

describe('readLocalAgentHookFootprint', () => {
  it('covers every registered hook target', () => {
    expect([...AGENT_HOOK_TARGETS].sort()).toEqual([
      'amp',
      'antigravity',
      'claude',
      'codebuddy',
      'codex',
      'command-code',
      'copilot',
      'cursor',
      'devin',
      'droid',
      'dsh',
      'gemini',
      'grok',
      'hermes',
      'jcode',
      'kimi',
      'kiro',
      'muse',
      'openclaude',
      'qoder',
      'qoder-cn',
      'qwen-code',
      'zcode'
    ])
  })

  it('counts a retired registration in a retained home even if another config is unreadable', () => {
    const paths = fixture()
    write(join(paths.userHome, '.claude', 'settings.json'), '{')
    const config = join(paths.dataRoot, 'codex-accounts', 'inactive', 'home', 'hooks.json')
    const retired = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: '/bin/sh "/old/agent-hooks/codex-hook.sh"' }] }
        ]
      }
    })
    write(config, retired)

    expect(readLocalAgentHookFootprint(paths)).toBe('present')
    expect(readFileSync(config, 'utf8')).toBe(retired)
  })

  it('counts a known approval but cannot infer absence from an unattributed positional approval', () => {
    const paths = fixture()
    const home = join(paths.userHome, '.codex')
    const config = join(home, 'config.toml')
    mkdirSync(home, { recursive: true })
    const [source] = getRealHomeHookKeySourcePaths(join(home, 'hooks.json'))
    const command = buildCodexHookCommand(getManagedScriptPath())
    const hash = computeOrcaCodexHookHashes(command).stop
    const approvalKey = JSON.stringify(`${source}:stop:0:0`)
    write(config, `[hooks.state.${approvalKey}]\ntrusted_hash = "sha256:unattributed"\n`)
    expect(readLocalAgentHookFootprint(paths)).toBe('unknown')

    write(config, `[hooks.state.${approvalKey}]\ntrusted_hash = "${hash}"\n`)
    expect(readLocalAgentHookFootprint(paths)).toBe('present')
  })

  it('distinguishes user-authored hooks from malformed settings, async PermissionRequest, and retained status lines', () => {
    const paths = fixture()
    const path = join(paths.userHome, '.claude', 'settings.json')
    write(path, '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"printf user-hook"}]}]}}')
    expect(readLocalAgentHookFootprint(paths)).toBe('absent')

    const asyncCommand = `${POSIX_HOOK_ASYNC_FLAG}${wrapRuntimeHomeHookCommand('claude-hook', {
      neutralJsonWhenMissing: true
    })}`
    write(
      path,
      JSON.stringify({
        hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: asyncCommand }] }] }
      })
    )
    expect(readLocalAgentHookFootprint(paths)).toBe('present')

    write(path, '{"hooks":{"Stop":[null]}}')
    expect(readLocalAgentHookFootprint(paths)).toBe('unknown')

    write(path, '{"statusLine":{"type":"command","command":42}}')
    expect(readLocalAgentHookFootprint(paths)).toBe('unknown')

    write(
      join(paths.dataRoot, 'claude-profiles', 'inactive', 'home', 'settings.json'),
      '{"statusLine":{"type":"command","command":"/bin/sh /old/agent-hooks/claude-statusline.sh"}}'
    )
    expect(readLocalAgentHookFootprint(paths)).toBe('present')
  })

  it.skipIf(process.platform !== 'linux')('reads distinct Unicode home paths independently', () => {
    const paths = fixture()
    const composed = join(paths.userHome, 'caf\u00e9')
    const decomposed = join(paths.userHome, 'cafe\u0301')
    mkdirSync(composed, { recursive: true })
    write(join(decomposed, 'settings.json'), '{')

    expect(readLocalAgentHookFootprint({ ...paths, claudeHomes: [composed, decomposed] })).toBe(
      'unknown'
    )
  })

  it('counts a script-only footprint and distinguishes it from an unrelated script', () => {
    const paths = fixture()
    const scripts = join(paths.userHome, '.orca', 'agent-hooks')
    write(join(scripts, 'user-hook.sh'), '#!/bin/sh\n')
    expect(readLocalAgentHookFootprint(paths)).toBe('absent')

    write(join(scripts, 'jcode-hook.sh'), '#!/bin/sh\n')
    expect(readLocalAgentHookFootprint(paths)).toBe('present')
  })

  it('detects Hermes plugins under a pinned profile HERMES_HOME', () => {
    const paths = fixture()
    const pinnedRoot = join(paths.userHome, 'pinned-hermes')
    vi.stubEnv('HERMES_HOME', join(pinnedRoot, 'profiles', 'work'))
    write(
      join(pinnedRoot, 'plugins', 'orca-status', 'plugin.yaml'),
      '# Managed by Orca. Do not edit; changes may be overwritten.\nname: orca-status\n'
    )
    expect(readLocalAgentHookFootprint(paths)).toBe('present')
  })

  it.each([
    [
      '.gemini/settings.json',
      '{"hooks":{"BeforeAgent":[{"hooks":[{"type":"command","command":"/bin/sh /old/agent-hooks/gemini-hook.sh"}]}]}}',
      'present'
    ],
    [
      '.gemini/settings.json',
      '{"hooks":{"BeforeAgent":[{"hooks":[{"type":"command","command":"printf user-gemini"}]}]}}',
      'absent'
    ],
    ['.gemini/settings.json', '\0\0\0\0', 'unknown'],
    [
      '.gemini/config/hooks.json',
      '{"orca-status":{"Stop":[{"command":"/bin/sh /old/agent-hooks/antigravity-hook.sh"}]}}',
      'present'
    ],
    [
      '.gemini/config/hooks.json',
      JSON.stringify({
        'orca-status': {
          Stop: [
            {
              command: wrapWindowsGuardedBatchHookCommand(
                'C:\\Users\\dev\\.orca\\agent-hooks\\antigravity-stop.cmd',
                { fallbackStdout: '{"decision":""}', stdinMayStayOpen: true }
              )
            }
          ]
        }
      }),
      'present'
    ],
    [
      '.factory/hooks/hooks.json',
      '{"Stop":[{"hooks":[{"type":"command","command":"/bin/sh /old/agent-hooks/droid-hook.sh"}]}]}',
      'present'
    ],
    [
      '.factory/hooks.json',
      '\uFEFF{"Stop":[{"hooks":[{"type":"command","command":"/bin/sh /old/agent-hooks/droid-hook.sh"}]}]}',
      'present'
    ],
    [
      '.dsh/cordis.patch.yml',
      "# >>> orca-managed-dsh-hooks (managed by Orca; do not edit) >>>\n- insert:\n    - id: orca-agent-hooks\n      config:\n        configPath: '/old/.orca/agent-hooks/dsh-hooks.json'\n# <<< orca-managed-dsh-hooks <<<\n",
      'present'
    ],
    [
      '.config/muse/settings.json',
      '{"schema_version":1,"managed_hooks_path":"/old/.orca/agent-hooks/muse-hooks.json"}',
      'present'
    ],
    ['.jcode/config.toml', 'hooks.turn_end = "/old/agent-hooks/jcode-hook.sh"\n', 'present'],
    ['.kiro/hooks/orca-agent-status.json', '{"version":"v1","hooks":[null]}', 'unknown'],
    ['.zcode/cli/config.json', '{"hooks":{"enabled":true,"events":{"Stop":[null]}}}', 'unknown'],
    ['.codex/orca-agent-status.config.toml', '# BEGIN ORCA AGENT STATUS HOOKS\n', 'present']
  ])(
    'does not admit a clean account when %s contains retained or unresolved evidence',
    (file, content, expected) => {
      const paths = fixture()
      write(join(paths.userHome, file), content)
      expect(readLocalAgentHookFootprint(paths)).toBe(expected)
    }
  )
})
