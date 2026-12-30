import { describe, expect, it } from 'vitest'
import { stripInheritedAgentSessionEnv } from './parent-agent-session-env'

describe('stripInheritedAgentSessionEnv host credential boundary', () => {
  it('strips inherited Orca host integration tokens on POSIX and Windows (case-insensitively)', () => {
    const posixEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      BW_SESSION: 'vault-session',
      ORCA_AZURE_DEVOPS_API_BASE_URL: 'https://tfs.example',
      ORCA_AZURE_DEVOPS_TOKEN: 'secret-1',
      ORCA_AZURE_DEVOPS_PAT: 'secret-2',
      ORCA_AZURE_DEVOPS_ACCESS_TOKEN: 'secret-3',
      ORCA_GITEA_TOKEN: 'secret-4',
      ORCA_BITBUCKET_ACCESS_TOKEN: 'secret-5',
      ORCA_BITBUCKET_API_TOKEN: 'secret-6'
    }
    stripInheritedAgentSessionEnv(posixEnv, { platform: 'linux' })
    expect(posixEnv).toEqual({
      PATH: '/usr/bin',
      ORCA_AZURE_DEVOPS_API_BASE_URL: 'https://tfs.example'
    })

    const winEnv: NodeJS.ProcessEnv = {
      PATH: 'C:\\Windows',
      Bw_Session: 'vault-session',
      orca_azure_devops_token: 'secret-1',
      Orca_Azure_Devops_Pat: 'secret-2',
      ORCA_AZURE_DEVOPS_ACCESS_TOKEN: 'secret-3',
      Orca_Gitea_Token: 'secret-4',
      orca_bitbucket_access_token: 'secret-5',
      orca_bitbucket_api_token: 'secret-6'
    }
    stripInheritedAgentSessionEnv(winEnv, { platform: 'win32' })
    expect(winEnv).toEqual({ PATH: 'C:\\Windows' })
  })

  it('preserves an explicit launchEnv override if deliberately provided', () => {
    const env: NodeJS.ProcessEnv = { ORCA_AZURE_DEVOPS_TOKEN: 'inherited-secret' }
    stripInheritedAgentSessionEnv(env, {
      platform: 'linux',
      launchEnv: { ORCA_AZURE_DEVOPS_TOKEN: 'explicit-value' }
    })
    expect(env).toEqual({ ORCA_AZURE_DEVOPS_TOKEN: 'explicit-value' })
  })
})

describe('stripInheritedAgentSessionEnv parent agent git overrides', () => {
  const strip = (
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = 'linux',
    launchEnv?: NodeJS.ProcessEnv
  ): NodeJS.ProcessEnv => {
    stripInheritedAgentSessionEnv(env, { platform, launchEnv })
    return env
  }

  it("drops only the values the parent agent forced, never the user's own", () => {
    expect(strip({ CLAUDECODE: '1', GIT_EDITOR: 'true', EDITOR: 'vim', PAGER: 'cat' })).toEqual({
      EDITOR: 'vim',
      PAGER: 'cat'
    })
    expect(
      strip({ CODEX_CI: '1', PAGER: 'cat', GIT_PAGER: 'cat', GH_PAGER: 'less', GIT_EDITOR: 'true' })
    ).toEqual({ GH_PAGER: 'less', GIT_EDITOR: 'true' })
    expect(strip({ GIT_EDITOR: 'true', PAGER: 'cat' })).toEqual({
      GIT_EDITOR: 'true',
      PAGER: 'cat'
    })
    expect(strip({ ClaudeCode: '1', Git_Editor: 'true' }, 'win32')).toEqual({})
    expect(
      strip({ CLAUDECODE: '1', GIT_EDITOR: 'true', git_editor: 'code --wait' }, 'win32', {
        git_editor: 'code --wait'
      })
    ).toEqual({ git_editor: 'code --wait' })
    expect(strip({ CLAUDECODE: '1', GIT_EDITOR: 'true' }, 'linux', { GIT_EDITOR: 'true' })).toEqual(
      { GIT_EDITOR: 'true' }
    )
    expect(
      strip({ CLAUDECODE: '1', GIT_EDITOR: 'true' }, 'linux', { GIT_EDITOR: undefined })
    ).toEqual({})
  })
})
