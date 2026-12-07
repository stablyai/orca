import { expect, it } from 'vitest'
import { ORCA_FORGE_CREDENTIAL_ENV_KEYS } from '../../../../shared/agent-launch/startup/orca-forge-credential-env'
import { nonInteractiveGitEnv, untranslatedGitOutputEnv } from './git-process-env'

const withTokens = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(ORCA_FORGE_CREDENTIAL_ENV_KEYS.map((key) => [key, `secret-${key}`])),
  ORCA_GITEA_API_BASE_URL: 'https://gitea.example.test',
  PATH: '/usr/bin'
})

it("drops Orca's forge credentials from every Git child environment (#44365)", () => {
  for (const env of [
    untranslatedGitOutputEnv(withTokens(), 'linux'),
    nonInteractiveGitEnv(withTokens(), 'linux')
  ]) {
    for (const key of ORCA_FORGE_CREDENTIAL_ENV_KEYS) {
      expect(env[key]).toBeUndefined()
    }
    expect(env.ORCA_GITEA_API_BASE_URL).toBe('https://gitea.example.test')
    expect(env.PATH).toBe('/usr/bin')
    expect(env.LC_ALL).toBe('en_US.UTF-8')
  }
})

it('matches forge credential names case-insensitively on Windows', () => {
  const env = untranslatedGitOutputEnv({ orca_gitea_token: 'secret', Path: 'C:\\Windows' }, 'win32')
  expect(env.orca_gitea_token).toBeUndefined()
  expect(env.Path).toBe('C:\\Windows')
})

it('does not mutate the caller environment', () => {
  const source = withTokens()
  untranslatedGitOutputEnv(source, 'linux')
  expect(source.ORCA_GITEA_TOKEN).toBe('secret-ORCA_GITEA_TOKEN')
})
