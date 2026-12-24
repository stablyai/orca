import type { OrcaWorkspaceProject } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { Shortcuts } from './shortcuts'

// A last segment with an extension is shown as a file until it is opened; opening checks the disk.
const FILE_LIKE = /\.[\p{L}\p{N}]{1,8}$/u

/** One collection per project declared in the workspace's orca.yaml, in file order. */
export function projectCollections(projects: readonly OrcaWorkspaceProject[]): Shortcuts['groups'] {
  return projects.map((project) => ({
    name: project.name,
    items: project.paths.map((path) => ({
      path,
      directory: !FILE_LIKE.test(path.split('/').at(-1) ?? '')
    }))
  }))
}
