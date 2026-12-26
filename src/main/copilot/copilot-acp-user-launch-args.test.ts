import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { COPILOT_LAUNCH_SPEC } from './copilot-acp-launch-spec'
import { resolveCopilotUserLaunchArgs } from './copilot-acp-user-launch-args'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('resolveCopilotUserLaunchArgs', () => {
  it('keeps flag-shaped operands out of the worker receipt after ACP filtering', () => {
    const saved = [
      '--add-dir=--private-project',
      '--deny-tool=--private-rule',
      '--allow-all',
      '--sandbox'
    ]
    expect(resolveCopilotUserLaunchArgs(saved, undefined, 'linux', 'names')).toEqual([
      '--add-dir',
      '--deny-tool',
      '--sandbox'
    ])
  })

  it('forwards safe Copilot ACP flags, expands ~ on path flags, and drops permission-widening, Orca-owned, and unknown flags', () => {
    expect(
      resolveCopilotUserLaunchArgs(
        [
          '--yolo',
          '--allow-all',
          '--allow-all-tools',
          '--allow-all-paths',
          '--allow-all-urls',
          '--allow-tool',
          'shell(git:*)',
          'write',
          '--allow-url=example.com',
          '--assisted-approval',
          '--trust-folder',
          '--allow-all-mcp-server-instructions',
          '--mcp-github-auth',
          'srv=https://example.com',
          '--extension-preload',
          '/tmp/preload.mjs',
          '--extension-sdk-path',
          '/tmp/sdk',
          '--model',
          'claude-sonnet-4',
          '--reasoning-effort',
          'high',
          '--mode',
          'plan',
          '--plan',
          '--autopilot',
          '--resume',
          'abc123',
          '--continue',
          '--no-custom-instructions',
          '-p',
          '--sandbox',
          '--prompt',
          '--experimental',
          '-context',
          'default',
          '--context',
          'default',
          '--agent=reviewer',
          '--add-dir',
          '~/docs',
          '--add-dir=~/extra',
          '--plugin-dir',
          '~',
          '--log-dir',
          '~/logs',
          '--log-level=warning',
          '--additional-mcp-config',
          '@~/mcp.json',
          '--add-github-mcp-tool',
          'get_issue',
          '--add-github-mcp-toolset=default',
          '--enable-mcp-server',
          'custom-mcp',
          '--disable-mcp-server',
          'github-mcp-server',
          '--auto-tier',
          'balanced',
          '--max-ai-credits',
          '100',
          '--max-autopilot-continues',
          '3',
          '--deny-tool',
          'shell(git push)',
          'write(.env)',
          '--deny-url=evil.example',
          '--available-tools',
          'view',
          'grep',
          '--excluded-tools',
          'web_fetch',
          '--secret-env-vars',
          'MY_SECRET',
          'OTHER_SECRET',
          '--disable-builtin-mcps',
          '--disable-client-telemetry',
          '--disallow-temp-dir',
          '--enable-all-github-mcp-tools',
          '--experimental',
          '--no-ask-user',
          '--no-auto-update',
          '--sandbox',
          '--unknown-flag',
          'ignored',
          '--',
          '--context',
          'long_context'
        ],
        '/Users/dev',
        'darwin'
      )
    ).toEqual([
      '--context',
      'default',
      '--agent',
      'reviewer',
      '--add-dir',
      '/Users/dev/docs',
      '--add-dir',
      '/Users/dev/extra',
      '--plugin-dir',
      '/Users/dev',
      '--log-dir',
      '/Users/dev/logs',
      '--log-level',
      'warning',
      '--additional-mcp-config',
      '@~/mcp.json',
      '--add-github-mcp-tool',
      'get_issue',
      '--add-github-mcp-toolset',
      'default',
      '--enable-mcp-server',
      'custom-mcp',
      '--disable-mcp-server',
      'github-mcp-server',
      '--auto-tier',
      'balanced',
      '--max-ai-credits',
      '100',
      '--max-autopilot-continues',
      '3',
      '--deny-tool',
      'shell(git push)',
      'write(.env)',
      '--deny-url',
      'evil.example',
      '--available-tools',
      'view',
      'grep',
      '--excluded-tools',
      'web_fetch',
      '--secret-env-vars',
      'MY_SECRET',
      'OTHER_SECRET',
      '--disable-builtin-mcps',
      '--disable-client-telemetry',
      '--disallow-temp-dir',
      '--enable-all-github-mcp-tools',
      '--experimental',
      '--no-ask-user',
      '--no-auto-update',
      '--sandbox'
    ])
  })

  it('scrubs case-varied Copilot permission env vars from the child env on win32', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const env: Record<string, string> = {
      copilot_allow_all: '1',
      Copilot_Assisted_Approval: '1',
      GH_HOST: 'github.example.com'
    }

    const envToDelete = COPILOT_LAUNCH_SPEC.scrubEnvironment?.(env, {}) ?? []
    const childEnv = resolveProviderChildEnv(
      { env, envToDelete },
      { COPILOT_ALLOW_ALL: '1', copilot_assisted_approval: '1', SYSTEMROOT: 'C:\\Windows' }
    )

    expect(env).toEqual({ GH_HOST: 'github.example.com' })
    expect(childEnv).toEqual({ GH_HOST: 'github.example.com', SYSTEMROOT: 'C:\\Windows' })
  })
})
