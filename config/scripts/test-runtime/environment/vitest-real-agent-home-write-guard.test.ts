import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { promises as fsPromises } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectFootprintCandidates } from '../../../../src/main/agent-hooks/installation/local-agent-hook-footprint-candidates'
import { SKILL_INSTALL_PROVIDERS } from '../../../../src/shared/skills/installation/skill-install-providers'
import {
  buildProtectedRoots,
  findProtectedRoot,
  takeRealAgentHomeWriteViolations
} from './vitest-real-agent-home-write-guard'

afterEach(() => {
  takeRealAgentHomeWriteViolations()
})

describe('buildProtectedRoots and findProtectedRoot', () => {
  it('covers every agent hook footprint path on the current platform', () => {
    const isWin = process.platform === 'win32'
    const home = isWin ? 'C:\\Users\\fake-real-home' : '/fake-real-home'
    const alt = isWin ? 'C:\\alt-agent-state' : '/alt-agent-state'
    const env: NodeJS.ProcessEnv = {
      XDG_CONFIG_HOME: join(alt, 'xdg-config'),
      XDG_DATA_HOME: join(alt, 'xdg-data'),
      APPDATA: join(alt, 'roaming'),
      LOCALAPPDATA: join(alt, 'local'),
      CLAUDE_CONFIG_DIR: join(alt, 'claude'),
      OPENCLAUDE_CONFIG_DIR: join(alt, 'openclaude'),
      CODEX_HOME: join(alt, 'codex'),
      QODER_CONFIG_DIR: join(alt, 'qoder-cfg'),
      QODER_CLI_HOME: join(alt, 'qoder-cli'),
      QODERCN_CONFIG_DIR: join(alt, 'qodercn-cfg'),
      QODERCN_CLI_HOME: join(alt, 'qodercn-cli'),
      QWEN_HOME: join(alt, 'qwen-home'),
      QWEN_CONFIG_DIR: join(alt, 'qwen-cfg'),
      QWEN_CLI_HOME: join(alt, 'qwen-cli'),
      CODEBUDDY_CONFIG_DIR: join(alt, 'codebuddy'),
      FACTORY_HOME_OVERRIDE: join(alt, 'factory-home'),
      GROK_HOME: join(alt, 'grok'),
      COPILOT_HOME: join(alt, 'copilot'),
      HERMES_HOME: join(alt, 'hermes'),
      KIMI_CODE_HOME: join(alt, 'kimi'),
      DSH_HOME: join(alt, 'dsh'),
      JCODE_HOME: join(alt, 'jcode'),
      KIRO_HOME: join(alt, 'kiro'),
      PI_CODING_AGENT_DIR: join(alt, 'pi-agent'),
      PI_CONFIG_DIR: '.custom-omp',
      PRIME_AGENT_CODING_AGENT_DIR: join(alt, 'prime-agent'),
      ZCODE_CLI_SETTINGS_FILE: join(alt, 'zcode-custom', 'setting.json')
    }
    const roots = buildProtectedRoots({ homes: [home], env, platform: process.platform })
    const candidates = collectFootprintCandidates(home, env, process.platform)
    const uncovered = [
      ...candidates.fileProbes.map((probe) => probe.path),
      ...candidates.directoryProbes.map((probe) => probe.path)
    ].filter((path) => !findProtectedRoot(path, roots, process.platform))
    expect(uncovered).toEqual([])
  })

  it.each([
    {
      platform: 'linux' as const,
      home: '/home/dev',
      p: posix,
      env: {
        XDG_CONFIG_HOME: '/srv/xdg-config',
        XDG_DATA_HOME: '/srv/xdg-data',
        PI_CODING_AGENT_DIR: '~/.custom-pi/agent',
        PI_CONFIG_DIR: '.omp-work',
        FACTORY_HOME_OVERRIDE: '/srv/factory-parent',
        ZCODE_CLI_SETTINGS_FILE: '/srv/zcode/setting.json'
      },
      blocked: [
        '/home/dev/.pi/agent/extensions/orca-agent-status.ts',
        '/home/dev/.omp/agent/extensions/orca-agent-status.ts',
        '/home/dev/.prime/agent/extensions/orca-agent-status.ts',
        '/home/dev/.config/opencode/plugins/orca-opencode-status.js',
        '/home/dev/.config/amp/plugins/orca-status.mjs',
        '/home/dev/.config/muse/settings.json',
        '/home/dev/.config/devin/config.json',
        '/home/dev/.config/orca/settings.json',
        '/home/dev/.local/share/mimocode/auth.json',
        '/home/dev/.local/share/opencode/opencode.db',
        '/home/dev/.opencode/opencode.json',
        '/home/dev/.mimocode/config.json',
        '/home/dev/.claude/settings.json',
        '/home/dev/.claude.json',
        '/home/dev/.claude.json.123.tmp',
        '/home/dev/.openclaude/settings.json',
        '/home/dev/.codex/hooks.json',
        '/home/dev/.gemini/settings.json',
        '/home/dev/.gemini/config/hooks.json',
        '/home/dev/.gemini/antigravity-cli/settings.json',
        '/home/dev/.cursor/hooks.json',
        '/home/dev/.copilot/hooks/orca.json',
        '/home/dev/.grok/hooks/orca-status.json',
        '/home/dev/.qoder/settings.json',
        '/home/dev/.qoder-cn/settings.json',
        '/home/dev/.qwen/settings.json',
        '/home/dev/.codebuddy/settings.json',
        '/home/dev/.factory/settings.json',
        '/home/dev/.commandcode/settings.json',
        '/home/dev/.hermes/config.yaml',
        '/home/dev/.kimi-code/config.toml',
        '/home/dev/.zcode/cli/config.json',
        '/home/dev/.dsh/cordis.patch.yml',
        '/home/dev/.jcode/config.toml',
        '/home/dev/.kiro/hooks/orca-status.json',
        '/home/dev/.agents/skills/demo/SKILL.md',
        '/srv/xdg-config/opencode/tui.json',
        '/srv/xdg-data/mimocode/auth.json',
        '/home/dev/.custom-pi/agent/extensions/orca-agent-status.ts',
        '/home/dev/.omp-work/agent/extensions/orca-agent-status.ts',
        '/srv/factory-parent/.factory/hooks.json',
        '/srv/zcode/setting.json',
        '/srv/zcode/.setting.json.123.tmp'
      ],
      allowed: [
        '/home/dev/.pi-other/file.ts',
        '/home/dev/.orca-relay/file.ts',
        '/home/dev/projects/orca/file.ts',
        '/srv/factory-parent/unrelated.txt'
      ]
    },
    {
      platform: 'darwin' as const,
      home: '/Users/Dev',
      p: posix,
      env: {},
      blocked: [
        '/Users/dev/Library/Application Support/orca/settings.json',
        '/Users/DEV/.pi/agent/extensions/orca-agent-status.ts',
        '/Users/dev/.config/opencode/plugins/orca-opencode-status.js',
        '/Users/dev/.gemini/config/hooks.json'
      ],
      allowed: ['/Users/dev/.pi-other/file.ts', '/tmp/orca-test/.pi/agent/file.ts']
    },
    {
      platform: 'win32' as const,
      home: 'C:\\Users\\Dev',
      p: win32,
      env: {
        AppData: 'D:\\Roaming',
        LocalAppData: 'D:\\Local',
        QODER_CLI_HOME: 'D:\\QoderParent'
      },
      blocked: [
        'C:\\Users\\Dev\\.pi\\agent\\extensions\\orca-agent-status.ts',
        'c:/users/dev/.omp/agent/extensions/orca-agent-status.ts',
        'C:\\Users\\Dev\\.prime\\agent\\extensions\\orca-agent-status.ts',
        'C:\\Users\\Dev\\.config\\opencode\\plugins\\orca-opencode-status.js',
        'C:\\Users\\Dev\\AppData\\Roaming\\orca\\settings.json',
        'C:\\Users\\Dev\\AppData\\Roaming\\devin\\config.json',
        'C:\\Users\\Dev\\AppData\\Local\\hermes\\config.yaml',
        'D:\\Roaming\\devin\\config.json',
        'D:\\Local\\hermes\\plugins\\orca-status\\plugin.py',
        'D:\\QoderParent\\.qoder\\settings.json'
      ],
      allowed: [
        'C:\\Users\\Dev\\.pi-other\\file.ts',
        'D:\\QoderParent\\unrelated.txt',
        'C:\\Temp\\orca-test\\.pi\\agent\\file.ts'
      ]
    }
  ])(
    'guards $platform agent folders and allows unrelated paths',
    ({ platform, home, p, env, blocked, allowed }) => {
      const roots = buildProtectedRoots({ homes: [home], env, platform })
      for (const target of blocked) {
        expect(findProtectedRoot(target, roots, platform), target).toBeDefined()
      }
      for (const provider of SKILL_INSTALL_PROVIDERS) {
        if (provider.globalSegments) {
          const skillPath = p.join(home, ...provider.globalSegments, 'demo', 'SKILL.md')
          expect(findProtectedRoot(skillPath, roots, platform), skillPath).toBeDefined()
        }
      }
      for (const target of allowed) {
        expect(findProtectedRoot(target, roots, platform), target).toBeUndefined()
      }
    }
  )
})

describe('live fs interception', () => {
  it('blocks writes to newly guarded agent homes before anything is written', async () => {
    const fakeHome = process.env.HOME || process.env.USERPROFILE
    expect(fakeHome).toBeTruthy()
    const targets = [
      join(fakeHome!, '.pi', 'agent', 'extensions', '.orca-guard-probe-never-written'),
      join(fakeHome!, '.omp', 'agent', 'extensions', '.orca-guard-probe-never-written'),
      join(fakeHome!, '.prime', 'agent', 'extensions', '.orca-guard-probe-never-written'),
      join(fakeHome!, '.config', 'opencode', 'plugins', '.orca-guard-probe-never-written'),
      join(fakeHome!, '.grok', 'hooks', '.orca-guard-probe-never-written')
    ]
    for (const target of targets) {
      try {
        expect(() => writeFileSync(target, 'should-not-write')).toThrow(
          /\[vitest real-agent-home guard\]/
        )
        await expect(fsPromises.writeFile(target, 'should-not-write')).rejects.toThrow(
          /\[vitest real-agent-home guard\]/
        )
        expect(() => mkdirSync(target, { recursive: true })).toThrow(
          /\[vitest real-agent-home guard\]/
        )
        expect(existsSync(target)).toBe(false)
      } finally {
        if (existsSync(target)) {
          rmSync(target, { recursive: true, force: true })
        }
      }
    }
    const violations = takeRealAgentHomeWriteViolations()
    expect(violations.length).toBeGreaterThanOrEqual(targets.length * 3)
    // Writes inside tmpdir remain allowed.
    const tempProbe = join(tmpdir(), `orca-guard-allowed-${process.pid}-${Date.now()}`)
    try {
      writeFileSync(tempProbe, 'ok')
      expect(existsSync(tempProbe)).toBe(true)
    } finally {
      rmSync(tempProbe, { force: true })
    }
  })
})
