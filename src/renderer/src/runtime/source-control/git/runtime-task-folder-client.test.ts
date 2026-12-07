import { describe, expect, it } from 'vitest'
import { taskFolderSourceControlTarget } from './runtime-task-folder-client'

describe('taskFolderSourceControlTarget', () => {
  it('routes only to this app or a server runtime, never to an SSH host or the unresolved owner', () => {
    expect(taskFolderSourceControlTarget(undefined)).toEqual({ kind: 'local' })
    expect(taskFolderSourceControlTarget('local')).toEqual({ kind: 'local' })
    expect(taskFolderSourceControlTarget('runtime:wsl-env')).toEqual({
      kind: 'environment',
      environmentId: 'wsl-env'
    })
    expect(taskFolderSourceControlTarget('ssh:box')).toBeNull()
    expect(taskFolderSourceControlTarget('runtime:unresolved-owner')).toBeNull()
  })
})
