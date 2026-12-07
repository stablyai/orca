import { expect, it } from 'vitest'
import { nonInteractiveGitEnv, untranslatedGitOutputEnv } from './git-process-env'

// Literal names, not the production list, so a key dropped from that list fails here.
const FORGE_CREDENTIAL_KEYS = [
  'ORCA_AZURE_DEVOPS_TOKEN',
  'ORCA_AZURE_DEVOPS_PAT',
  'ORCA_AZURE_DEVOPS_ACCESS_TOKEN',
  'ORCA_GITEA_TOKEN',
  'ORCA_BITBUCKET_ACCESS_TOKEN',
  'ORCA_BITBUCKET_API_TOKEN'
]

const withTokens = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(FORGE_CREDENTIAL_KEYS.map((key) => [key, `secret-${key}`])),
  ORCA_GITEA_API_BASE_URL: 'https://gitea.example.test',
  PATH: '/usr/bin'
})

it("drops Orca's forge credentials from every Git child environment (#44365)", () => {
  for (const env of [
    untranslatedGitOutputEnv(withTokens(), 'linux'),
    nonInteractiveGitEnv(withTokens(), 'linux')
  ]) {
    for (const key of FORGE_CREDENTIAL_KEYS) {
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
