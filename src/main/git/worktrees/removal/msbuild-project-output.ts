import type { Dirent } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { openDirectory } from '../../../../shared/open-directory'

// MSBuild writes bin/ and obj/ beside the project file; elsewhere a bin/ can hold hand-written files.
const PROJECT_OUTPUT_DIRECTORY_NAMES: ReadonlySet<string> = new Set(['bin', 'obj'])
const PROJECT_FILE_SUFFIXES = ['.csproj', '.fsproj', '.vbproj']
// A parent this large is not a project directory worth proving; its output stays at risk.
const MAX_PROJECT_DIRECTORY_ENTRIES = 1_000

/** Regenerable only when its parent directory holds a project file. */
export function isProjectOutputDirectoryName(name: string): boolean {
  return PROJECT_OUTPUT_DIRECTORY_NAMES.has(name.toLowerCase())
}

// A directory named App.csproj proves nothing; a symlink counts only when it resolves to a file.
export async function isProjectFileEntry(directory: string, entry: Dirent): Promise<boolean> {
  const lowerName = entry.name.toLowerCase()
  if (!PROJECT_FILE_SUFFIXES.some((suffix) => lowerName.endsWith(suffix))) {
    return false
  }
  if (!entry.isSymbolicLink()) {
    return entry.isFile()
  }
  try {
    return (await stat(join(directory, entry.name))).isFile()
  } catch {
    return false
  }
}

/** Drops paths inside a bin/ or obj/ beside a project file, listing each candidate project directory once. */
export async function dropProjectOutputPaths(
  worktreePath: string,
  paths: readonly string[],
  signal: AbortSignal
): Promise<string[]> {
  const projectDirectories = new Map<string, Promise<boolean>>()
  const hasProjectFile = (relativeDirectory: string): Promise<boolean> => {
    let result = projectDirectories.get(relativeDirectory)
    if (!result) {
      result = containsProjectFile(join(worktreePath, relativeDirectory), signal)
      projectDirectories.set(relativeDirectory, result)
    }
    return result
  }
  const kept: string[] = []
  for (const relativePath of paths) {
    if (!(await isInsideProjectOutput(relativePath, hasProjectFile))) {
      kept.push(relativePath)
    }
  }
  return kept
}

async function isInsideProjectOutput(
  relativePath: string,
  hasProjectFile: (relativeDirectory: string) => Promise<boolean>
): Promise<boolean> {
  const segments = relativePath.split('/')
  // A trailing slash leaves an empty last segment, so only directories match here.
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (
      isProjectOutputDirectoryName(segments[index]) &&
      (await hasProjectFile(segments.slice(0, index).join('/')))
    ) {
      return true
    }
  }
  return false
}

async function containsProjectFile(directory: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return false
  }
  try {
    let visited = 0
    // Streamed and capped: a candidate parent can be arbitrarily large (Windows lists it in full).
    for await (const entry of await openDirectory(directory)) {
      if (await isProjectFileEntry(directory, entry)) {
        return true
      }
      visited += 1
      if (visited >= MAX_PROJECT_DIRECTORY_ENTRIES || signal.aborted) {
        return false
      }
    }
    return false
  } catch {
    // An unreadable directory proves nothing, so its output stays at risk.
    return false
  }
}
