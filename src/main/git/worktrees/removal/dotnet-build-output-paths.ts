import { join } from 'node:path'
import { openDirectory } from '../../../../shared/open-directory'

const DOTNET_BUILD_DIRECTORY_NAMES = new Set(['bin', 'obj'])
const DOTNET_PROJECT_SUFFIXES = ['.csproj', '.fsproj', '.vbproj']

/**
 * Drop `bin/` and `obj/` paths whose folder holds a .NET project file: that build output is
 * regenerable. Other projects keep hand-written files in folders of those names (#59539).
 */
export async function withoutDotNetBuildOutput(
  worktreePath: string,
  relativePaths: readonly string[],
  shouldStop: () => boolean
): Promise<string[]> {
  const projectDirectories = new Map<string, boolean>()
  const kept: string[] = []
  for (const relativePath of relativePaths) {
    const parent = dotNetBuildParent(relativePath)
    if (parent === null || shouldStop()) {
      kept.push(relativePath)
      continue
    }
    let hasProject = projectDirectories.get(parent)
    if (hasProject === undefined) {
      hasProject = await hasDotNetProjectFile(join(worktreePath, parent))
      projectDirectories.set(parent, hasProject)
    }
    if (!hasProject) {
      kept.push(relativePath)
    }
  }
  return kept
}

function dotNetBuildParent(relativePath: string): string | null {
  const segments = relativePath.split('/').filter((segment) => segment.length > 0)
  const index = segments.findIndex((segment) => DOTNET_BUILD_DIRECTORY_NAMES.has(segment))
  return index === -1 ? null : segments.slice(0, index).join('/')
}

async function hasDotNetProjectFile(directory: string): Promise<boolean> {
  try {
    for await (const child of await openDirectory(directory)) {
      if (child.isDirectory()) {
        continue
      }
      const name = child.name.toLowerCase()
      if (DOTNET_PROJECT_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
        return true
      }
    }
  } catch {
    return false
  }
  return false
}
