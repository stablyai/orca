import { describe, expect, it } from 'vitest'
import { buildHostedRemoteFileUrl } from './hosted-remote-url'

describe('buildHostedRemoteFileUrl', () => {
  it('preserves slashes in branch names for GitHub, GitLab, and Bitbucket file URLs', () => {
    expect(
      buildHostedRemoteFileUrl(
        'https://github.com/stablyai/orca.git',
        'src/index.ts',
        'feat/login',
        10,
        15
      )
    ).toBe('https://github.com/stablyai/orca/blob/feat/login/src/index.ts#L10-L15')

    expect(
      buildHostedRemoteFileUrl(
        'git@gitlab.com:group/sub/repo.git',
        'src/app.ts',
        'fix/auth/token',
        42
      )
    ).toBe('https://gitlab.com/group/sub/repo/-/blob/fix/auth/token/src/app.ts#L42')

    expect(
      buildHostedRemoteFileUrl(
        'https://bitbucket.org/team/repo.git',
        'src/app.ts',
        'release/v2',
        7,
        9
      )
    ).toBe('https://bitbucket.org/team/repo/src/release/v2/src/app.ts#app.ts-7:9')
  })

  it('still percent-encodes special characters within each branch segment', () => {
    expect(
      buildHostedRemoteFileUrl(
        'https://github.com/stablyai/orca.git',
        'src/index.ts',
        'feat/issue#42+v2',
        1
      )
    ).toBe('https://github.com/stablyai/orca/blob/feat/issue%2342%2Bv2/src/index.ts#L1')
  })

  it('keeps plain branch names and commit SHAs unchanged', () => {
    expect(
      buildHostedRemoteFileUrl('https://github.com/stablyai/orca.git', 'README.md', 'main', 3)
    ).toBe('https://github.com/stablyai/orca/blob/main/README.md#L3')
  })
})
