import { describe, expect, it } from 'vitest'
import {
  ORCA_HOST_CREDENTIAL_ENV_KEYS,
  stripInheritedAgentSessionEnv
} from './parent-agent-session-env'

describe('stripInheritedAgentSessionEnv host credential boundary', () => {
  it('strips inherited Orca host integration tokens on POSIX and Windows (case-insensitively)', () => {
    const posixEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      ORCA_AZURE_DEVOPS_API_BASE_URL: 'https://tfs.example'
    }
    for (const key of ORCA_HOST_CREDENTIAL_ENV_KEYS) {
      posixEnv[key] = 'secret-value'
    }
    stripInheritedAgentSessionEnv(posixEnv, { platform: 'linux' })
    expect(posixEnv).toEqual({
      PATH: '/usr/bin',
      ORCA_AZURE_DEVOPS_API_BASE_URL: 'https://tfs.example'
    })

    const winEnv: NodeJS.ProcessEnv = {
      PATH: 'C:\\Windows',
      orca_azure_devops_token: 'secret-value',
      Orca_Gitea_Token: 'secret-value',
      orca_bitbucket_api_token: 'secret-value'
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
