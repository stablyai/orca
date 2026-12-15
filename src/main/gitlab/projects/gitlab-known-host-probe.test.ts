import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetKnownHostsCache,
  getGlabHostSubfolder,
  parseGlabAuthStatusHosts,
  rememberGlabHostSubfolders
} from './gitlab-known-host-probe'

describe('parseGlabAuthStatusHosts', () => {
  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n']
  ])('reads ported host headers from %s output', (_label, eol) => {
    const output = [
      'gitlab.com',
      '  ✓ Logged in to gitlab.com as alice (keyring)',
      'gitlab.internal:8443',
      '  x No token found',
      ''
    ].join(eol)

    expect(parseGlabAuthStatusHosts(output)).toEqual(['gitlab.com', 'gitlab.internal:8443'])
  })
})

describe('glab host subfolders', () => {
  afterEach(() => {
    _resetKnownHostsCache()
  })

  it('reads the Subfolder line from colored CRLF output', () => {
    const bold = (text: string): string => `\u001b[1m${text}\u001b[0m`
    const check = '\u001b[0;32m\u2713\u001b[0m'
    const output = [
      bold('Mounted.Example:8443'),
      `  ${check} Logged in to mounted.example:8443 as alice (keyring)`,
      `  ${check} Subfolder: ${bold('tools/gitlab')}`,
      bold('gitlab.com'),
      `  ${check} Logged in to gitlab.com as alice (keyring)`,
      `  ${check} REST API Endpoint: ${bold('https://gitlab.com/api/v4/')}`,
      ''
    ].join('\r\n')

    rememberGlabHostSubfolders(output)

    expect(getGlabHostSubfolder('mounted.example:8443')).toBe('tools/gitlab')
    expect(getGlabHostSubfolder('gitlab.com')).toBeUndefined()
  })

  it('falls back to the REST endpoint path and keeps execution contexts apart', () => {
    rememberGlabHostSubfolders(
      ['legacy.example', '  \u2713 REST API Endpoint: https://legacy.example/gitlab/api/v4/'].join(
        '\n'
      ),
      'ssh-1'
    )

    expect(getGlabHostSubfolder('legacy.example', 'ssh-1')).toBe('gitlab')
    expect(getGlabHostSubfolder('legacy.example')).toBeUndefined()
    expect(getGlabHostSubfolder('legacy.example', null, { wslDistro: 'Ubuntu' })).toBeUndefined()
  })

  it('does not credit an unrecognized host header to the host above it', () => {
    rememberGlabHostSubfolders(
      [
        'root.example',
        '  \u2713 Logged in to root.example as alice (keyring)',
        'my_gitlab.local',
        '  \u2713 Subfolder: gitlab',
        ''
      ].join('\n')
    )

    expect(getGlabHostSubfolder('root.example')).toBeUndefined()
  })

  it('forgets a subfolder once the host block reports none', () => {
    rememberGlabHostSubfolders(
      [
        'moved.example',
        '  \u2713 Subfolder: gitlab',
        'kept.example',
        '  \u2713 Subfolder: git'
      ].join('\n')
    )
    rememberGlabHostSubfolders(
      ['moved.example', '  \u2713 Logged in to moved.example as alice (keyring)'].join('\n')
    )

    expect(getGlabHostSubfolder('moved.example')).toBeUndefined()
    expect(getGlabHostSubfolder('kept.example')).toBe('git')
  })
})
