import { afterEach, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { resolveLocalLaunchScopeRuntime } from './local-project-runtime-resolution'
import {
  multiRepoFolder,
  multiRepoFolderStore
} from '../../../shared/folder-workspaces/multi-repo-folder.test-fixture'

const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it('applies the global WSL default to a local folder workspace that spans several repos', () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  expect(
    resolveLocalLaunchScopeRuntime(multiRepoFolderStore('Debian'), {
      id: folderWorkspaceKey(multiRepoFolder.id),
      path: multiRepoFolder.folderPath,
      connectionId: null,
      repo: null,
      folderWorkspace: multiRepoFolder
    })
  ).toMatchObject({
    status: 'resolved',
    runtime: { kind: 'wsl', distro: 'Debian', reason: 'global-default' }
  })
})
