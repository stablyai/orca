import { describe, expect, it } from 'vitest'
import { resolveSidecarCliEnv } from '../../native-chat/prompt-suggestions/prompt-suggestion-sidecar-cli-env'
import {
  applyCodexHomeOverride,
  prepareLocalCommitMessageAgentEnv
} from './commit-message-agent-environment'

describe('Codex home environment overrides', () => {
  it('strips matching case-insensitive Windows CODEX_HOME overlays and avoids duplicate keys', () => {
    const inherited = {
      codex_home: 'C:\\orca\\codex-a',
      orca_codex_home: 'C:\\orca\\codex-a',
      Path: 'C:\\Windows'
    }

    expect(applyCodexHomeOverride(inherited, null, 'win32')).toEqual({ Path: 'C:\\Windows' })
    expect(applyCodexHomeOverride(inherited, 'C:\\orca\\codex-b', 'win32')).toEqual({
      CODEX_HOME: 'C:\\orca\\codex-b',
      Path: 'C:\\Windows'
    })
    expect(
      applyCodexHomeOverride(
        { codex_home: 'C:\\user\\custom', orca_codex_home: 'C:\\orca\\codex-a' },
        null,
        'win32'
      )
    ).toEqual({ codex_home: 'C:\\user\\custom' })
    expect(
      applyCodexHomeOverride(
        {
          CODEX_HOME: 'C:\\orca\\codex-a',
          codex_home: 'C:\\user\\custom',
          ORCA_CODEX_HOME: 'C:\\orca\\codex-a'
        },
        null,
        'win32'
      )
    ).toEqual({ codex_home: 'C:\\user\\custom' })
  })

  it('drops stale ORCA_CODEX_HOME when pinning a managed home in commit and sidecar env', async () => {
    const hostBase = { CODEX_HOME: '/old-home', ORCA_CODEX_HOME: '/old-home', PATH: '/usr/bin' }
    const commitEnv = await prepareLocalCommitMessageAgentEnv('codex', {
      resolveBaseEnvironment: async () => hostBase,
      prepareForCodexLaunch: async () => '/new-home'
    })
    const sidecarEnv = await resolveSidecarCliEnv(
      'codex',
      hostBase,
      { prepareForCodexLaunch: async () => '/new-home' },
      undefined
    )

    expect(commitEnv).toEqual({ ok: true, env: { CODEX_HOME: '/new-home', PATH: '/usr/bin' } })
    expect(sidecarEnv).toEqual({ ok: true, env: { CODEX_HOME: '/new-home', PATH: '/usr/bin' } })
  })
})
