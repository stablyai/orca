import { afterEach, expect, it } from 'vitest'
import {
  multiRepoFolder,
  multiRepoFolderStore
} from '../../shared/folder-workspaces/multi-repo-folder.test-fixture'
import { resolveWorkspaceAgentDetectionHost } from './workspace-agent-detection'

const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it('detects agents in the WSL runtime for a local folder workspace that spans several repos', () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  expect(
    resolveWorkspaceAgentDetectionHost(multiRepoFolderStore('Ubuntu'), {
      kind: 'folder',
      folderWorkspaceId: multiRepoFolder.id
    })
  ).toMatchObject({
    kind: 'local',
    context: { projectRuntime: { status: 'resolved', runtime: { kind: 'wsl', distro: 'Ubuntu' } } }
  })
})
