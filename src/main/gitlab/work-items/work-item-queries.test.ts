import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const glabMock = vi.hoisted(() => vi.fn())
vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glabMock
}))

import { _resetKnownHostsCache } from '../projects/gitlab-known-host-probe'
import { getWorkItemByProjectRef } from './work-item-queries'

describe('getWorkItemByProjectRef', () => {
  beforeEach(() => {
    _resetKnownHostsCache()
    glabMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    _resetKnownHostsCache()
  })

  it('strips a configured instance subfolder only when stripSubfolder is enabled', async () => {
    const apiPaths: string[] = []
    glabMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          stdout: [
            'git.corp.example',
            '  ✓ Logged in to git.corp.example as alice (keyring)',
            '  ✓ REST API Endpoint: https://git.corp.example/gitlab/api/v4/'
          ].join('\n'),
          stderr: ''
        }
      }
      if (args[0] === 'api') {
        apiPaths.push(args.at(-1) ?? '')
        return {
          stdout: JSON.stringify({
            id: 9,
            iid: 42,
            title: 'Fix subfolder lookup',
            state: 'opened',
            web_url: 'https://git.corp.example/gitlab/team/app/-/issues/42'
          }),
          stderr: ''
        }
      }
      return { stdout: '', stderr: '' }
    })

    const pasted = await getWorkItemByProjectRef(
      '/repo',
      { host: 'git.corp.example', path: 'gitlab/team/app' },
      42,
      'issue',
      null,
      {},
      { stripSubfolder: true }
    )
    expect(apiPaths).toEqual(['projects/team%2Fapp/issues/42'])
    expect(pasted?.projectRef).toEqual({
      host: 'git.corp.example',
      path: 'team/app',
      subfolder: 'gitlab'
    })

    // Already-resolved project paths (e.g. a real group named `gitlab`) must not be stripped again.
    apiPaths.length = 0
    await getWorkItemByProjectRef(
      '/repo',
      { host: 'git.corp.example', path: 'gitlab/team/app' },
      42,
      'issue'
    )
    expect(apiPaths).toEqual(['projects/gitlab%2Fteam%2Fapp/issues/42'])
  })
})
