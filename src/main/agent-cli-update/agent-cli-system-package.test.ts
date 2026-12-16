import { describe, expect, it } from 'vitest'
import { SYSTEM_PACKAGE_MANAGERS } from './agent-cli-system-package'

// Output captured from the real tools with Claude Code's official packages installed.
const APT_POLICY = `claude-code:
  Installed: 2.1.332-1
  Candidate: 2.1.345-1
  Version table:
     2.1.345-1 500
        500 https://downloads.claude.ai/claude-code/apt/stable stable/main amd64 Packages
 *** 2.1.332-1 500
        500 https://downloads.claude.ai/claude-code/apt/stable stable/main amd64 Packages
        100 /var/lib/dpkg/status
`
// A pin holds the candidate below the newest version in the table.
const APT_PINNED = APT_POLICY.replace('Candidate: 2.1.345-1', 'Candidate: 2.1.332-1')
// An image whose package lists were deleted knows only what is installed.
const APT_NO_LISTS = `claude-code:
  Installed: 2.1.332-1
  Candidate: 2.1.332-1
  Version table:
 *** 2.1.332-1 100
        100 /var/lib/dpkg/status
`
const APK_POLICY = `claude-code policy:
  2.1.109-r1:
    lib/apk/db/installed
  2.1.332-r1:
    https://downloads.claude.ai/claude-code/apk/stable
  2.1.345-r1:
    https://downloads.claude.ai/claude-code/apk/stable
`
// `apk upgrade` never takes a version that only a tagged repository carries.
const APK_TAGGED = `${APK_POLICY}  2.1.349-r1:
    @latest https://downloads.claude.ai/claude-code/apk/latest
`
const APK_NO_LISTS = `claude-code policy:
  2.1.109-r1:
    lib/apk/db/installed
`

describe('system package answers', () => {
  it.each([
    ['pacman', '2.1.346-1\n', '2.1.346'],
    ['pacman', '1:0.177.3-2\n', '0.177.3'],
    // A package that isn't versioned like the CLI can't price its update.
    ['pacman', '20261201-1\n', null],
    ['apt', APT_POLICY, '2.1.345'],
    ['apt', APT_PINNED, '2.1.332'],
    ['apt', APT_NO_LISTS, null],
    ['apt', APT_POLICY.replace('Candidate: 2.1.345-1', 'Candidate: (none)'), null],
    ['dnf', '2.1.345\n', '2.1.345'],
    ['apk', APK_POLICY, '2.1.345'],
    ['apk', APK_TAGGED, '2.1.345'],
    ['apk', APK_NO_LISTS, null]
  ] as const)('%s offers %j as %s', (manager, stdout, version) => {
    expect(SYSTEM_PACKAGE_MANAGERS[manager].readOffer(stdout).candidateVersion).toBe(version)
  })

  it.each([
    [
      'pacman',
      '/usr/bin/claude is owned by claude-code 2.1.346-1\n',
      { name: 'claude-code', installedVersion: '2.1.346' }
    ],
    ['apt', 'claude-code: /usr/bin/claude\n', { name: 'claude-code' }],
    ['apt', 'claude-code:amd64: /usr/bin/claude\n', { name: 'claude-code' }],
    ['apt', 'diversion by dash from: /bin/sh\n', null],
    ['dnf', 'claude-code 2.1.332\n', { name: 'claude-code', installedVersion: '2.1.332' }],
    ['dnf', 'file /usr/bin/x is not owned by any package\n', null],
    [
      'apk',
      '/usr/bin/claude is owned by claude-code-2.1.109-r1\n',
      { name: 'claude-code', installedVersion: '2.1.109' }
    ]
  ] as const)('%s names the owner in %j', (manager, stdout, owner) => {
    expect(SYSTEM_PACKAGE_MANAGERS[manager].readOwner(stdout)).toEqual(owner)
  })

  it('apt names the installed version with its offer', () => {
    expect(SYSTEM_PACKAGE_MANAGERS.apt.readOffer(APT_POLICY).installedVersion).toBe('2.1.332')
  })
})
