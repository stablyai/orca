import { defineFixture } from '../../../../component-fixtures/component-fixture'
import DeleteThreadDialog from './DeleteThreadDialog'
import type { ThreadDeleteModalData } from './thread-workspace-delete'

function dialogFixture(modalData: Partial<ThreadDeleteModalData>) {
  return defineFixture({
    width: 640,
    store: {
      activeModal: 'delete-thread',
      modalData: {
        targets: [
          {
            ownerChanged: () => false,
            folderWorkspaceId: 'one',
            executionHostId: 'local',
            folderPath: '/threads/one'
          }
        ],
        name: 'New thread',
        keptFolders: [],
        keepsFilesOn: [],
        ...modalData
      }
    },
    render: () => (
      <div className="h-[300px] bg-background">
        <DeleteThreadDialog />
      </div>
    )
  })
}

export const noFiles = dialogFixture({})
export const withFiles = dialogFixture({
  name: 'Compare the pricing pages',
  keptFolders: [{ name: 'Compare the pricing pages', path: '/threads/one' }]
})
export const severalAcrossHosts = dialogFixture({
  targets: [
    {
      ownerChanged: () => false,
      folderWorkspaceId: 'one',
      executionHostId: 'local',
      folderPath: '/threads/one'
    },
    {
      ownerChanged: () => false,
      folderWorkspaceId: 'two',
      executionHostId: 'ssh:build-box',
      folderPath: '/threads/two'
    },
    {
      ownerChanged: () => false,
      folderWorkspaceId: 'three',
      executionHostId: 'local',
      folderPath: '/threads/three'
    }
  ],
  keptFolders: [
    { name: 'Compare the pricing pages', path: '/threads/one' },
    { name: 'Plan the offsite', path: '/threads/three' }
  ],
  keepsFilesOn: ['ssh:build-box']
})
