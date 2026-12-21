import { expect, it } from 'vitest'
import { collectionSources, projectCollections } from './project-collections'
import type { TreeNode, FileExplorerOperationOwner } from '../tree/file-explorer-types'
import { readShortcuts } from './shortcuts'

it('derives project links without traversing symlinks, secrets or another host', () => {
  const owner: FileExplorerOperationOwner = { kind: 'ssh', connectionId: 'one' }
  const node = (relativePath: string, extra: Partial<TreeNode> = {}): TreeNode => ({
    name: relativePath.split('/').at(-1)!,
    relativePath,
    path: `/w/${relativePath}`,
    isDirectory: true,
    operationOwner: owner,
    depth: 0,
    ...extra
  })
  const root = {
    children: [
      node('repos'),
      node('notes'),
      node('.secrets'),
      node('prototype', { isSymlink: true }),
      node('design', { outsideProject: true }),
      node('projects', { operationOwner: { kind: 'local' } })
    ]
  }
  expect(collectionSources('/w', owner, root).map((n) => n.name)).toEqual(['repos', 'notes'])
  const cache = {
    '/w/repos': {
      children: [
        node('repos/OY-front'),
        node('repos/orca-project-view'),
        node('repos/OY-test', { operationOwner: { kind: 'local' } }),
        node('repos/../OY'),
        node('repos/OY-secret'),
        node('repos/yukie', { isSymlink: true })
      ]
    },
    '/w/notes': {
      children: [
        node('notes/openyards'),
        node('notes/persistant'),
        node('notes/openyards.env', { isDirectory: false })
      ]
    }
  }
  const groups = projectCollections('/w', owner, root, cache)
  expect(groups).toEqual([
    {
      name: 'OpenYards',
      items: [
        { path: 'repos/OY-front', directory: true },
        { path: 'notes/openyards', directory: true }
      ]
    },
    {
      name: 'Persistant',
      items: [
        { path: 'repos/orca-project-view', directory: true },
        { path: 'notes/persistant', directory: true }
      ]
    }
  ])
  const persisted = readShortcuts(
    JSON.stringify({
      automatic: 'OpenYards',
      hidden: ['notes/openyards', '../secret'],
      groups: [{ name: 'OpenYards', items: [] }]
    }),
    '/w'
  )
  expect(persisted.hidden).toEqual(['notes/openyards'])
  expect(persisted.groups[1]).toEqual({ name: 'OpenYards', items: [] })
})
