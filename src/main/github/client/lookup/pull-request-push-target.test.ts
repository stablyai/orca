import { describe, expect, it } from 'vitest'
import { pickPushRemoteUrl } from './pull-request-push-target'

const cloneUrl = 'https://github.com/forker/repo.git'
const sshUrl = 'git@github.com:forker/repo.git'

describe('pickPushRemoteUrl', () => {
  it('keeps SSH transport for GHEC org-<id>@ SCP remotes, userless github.com: remotes, and SSH schemes', () => {
    for (const originUrl of [
      'git@github.com:owner/repo.git',
      'org-12345@github.com:owner/repo.git',
      'github.com:owner/repo.git',
      'ssh://git@github.com/owner/repo.git',
      'git+ssh://git@github.com/owner/repo.git',
      'SSH://git@ssh.github.com:443/owner/repo.git',
      'https://ssh.ghe.example.com/owner/repo.git'
    ]) {
      expect(pickPushRemoteUrl({ originUrl, cloneUrl, sshUrl })).toBe(sshUrl)
    }
  })

  it('uses HTTPS cloneUrl for standard HTTPS origins or missing origin', () => {
    expect(
      pickPushRemoteUrl({ originUrl: 'https://github.com/owner/repo.git', cloneUrl, sshUrl })
    ).toBe(cloneUrl)
    expect(pickPushRemoteUrl({ originUrl: null, cloneUrl, sshUrl })).toBe(cloneUrl)
  })
})
