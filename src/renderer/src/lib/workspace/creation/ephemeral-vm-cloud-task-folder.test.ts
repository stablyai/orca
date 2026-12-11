import { describe, expect, it } from 'vitest'
import {
  cloudTaskFolderMemberBaseBranches,
  cloudTaskFolderMembers,
  cloudTaskFolderSetupArgs
} from './ephemeral-vm-cloud-task-folder'

const plan = {
  sandboxProjectId: 'orca-cloud:p1',
  checkouts: [
    {
      url: 'https://github.com/acme/api',
      fullName: 'acme/api',
      dir: 'api',
      memberId: 'm-api',
      ref: 'develop'
    },
    { url: 'https://github.com/acme/web', fullName: 'acme/web', dir: 'web', memberId: 'm-web' }
  ]
}

describe('Cloud task folder on the sandbox', () => {
  it('registers the project folder as a plain folder under the sandbox’s project id', () => {
    expect(
      cloudTaskFolderSetupArgs(plan, {
        projectId: 'p1',
        hostId: 'runtime:env-1',
        path: '/vercel/sandbox/project',
        setupMethod: 'imported-existing-folder'
      })
    ).toEqual({
      projectId: 'orca-cloud:p1',
      hostId: 'runtime:env-1',
      path: '/vercel/sandbox/project',
      setupMethod: 'imported-existing-folder',
      kind: 'folder'
    })
  })

  it('makes each clone a git member bound to the VM’s own host, as a nested import does', () => {
    expect(cloudTaskFolderMembers('/vercel/sandbox/project/', plan)).toEqual([
      {
        id: 'member_api',
        displayName: 'api',
        kind: 'git',
        sourcePath: '/vercel/sandbox/project/api',
        sourceHostId: 'local',
        relativePath: 'api',
        defaultBaseBranch: 'develop'
      },
      {
        id: 'member_web',
        displayName: 'web',
        kind: 'git',
        sourcePath: '/vercel/sandbox/project/web',
        sourceHostId: 'local',
        relativePath: 'web'
      }
    ])
  })

  it('carries the composer’s per-repo base branches to the sandbox’s member ids', () => {
    expect(
      cloudTaskFolderMemberBaseBranches(plan, {
        'm-web': ' feature/x ',
        'm-api': ' ',
        other: 'main'
      })
    ).toEqual({ member_web: 'feature/x' })
    expect(cloudTaskFolderMemberBaseBranches(plan, undefined)).toBeUndefined()
    expect(cloudTaskFolderMemberBaseBranches(plan, { other: 'main' })).toBeUndefined()
  })
})
