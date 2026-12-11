import { win32 as pathWin32 } from 'node:path'
import { windowsPathSegmentKey } from './windows-shell-path-ownership'

// Why: these trees hold Git for Windows' MSYS tools (GNU tar, find, sort, ...) that
// would otherwise shadow the Windows tools of the same name.
const MSYS_TREES = ['usr', 'mingw64', 'mingw32', 'clangarm64']

// Why: kept here, apart from the hydration module, so PATH merges outside startup can read it cheaply.
let configuredGitBashPath: string | null = null

/** The Git Bash that profile hydration runs on Windows, or null when the terminal shell is not Git Bash. */
export function setConfiguredGitBashPath(gitBashPath: string | null): void {
  configuredGitBashPath = gitBashPath
}

export function getConfiguredGitBashPath(): string | null {
  return configuredGitBashPath
}

/** Resolve the Git for Windows install root from `<root>\bin\bash.exe` or `<root>\usr\bin\bash.exe`. */
export function resolveGitInstallRoot(gitBashPath: string): string | null {
  const normalized = pathWin32.normalize(gitBashPath)
  if (pathWin32.basename(normalized).toLowerCase() !== 'bash.exe') {
    return null
  }
  let directory = pathWin32.dirname(normalized)
  if (pathWin32.basename(directory).toLowerCase() !== 'bin') {
    return null
  }
  directory = pathWin32.dirname(directory)
  if (pathWin32.basename(directory).toLowerCase() === 'usr') {
    directory = pathWin32.dirname(directory)
  }
  return directory
}

/**
 * Move Git for Windows' MSYS directories behind every other segment. The Git Bash login
 * profile lists them first, but native children outside Git Bash must keep resolving
 * Windows tools such as System32's tar.exe. Git Bash terminals prepend them again in
 * /etc/profile, so they are unaffected.
 */
export function moveMsysSegmentsLast(
  segments: string[],
  gitBashPath: string | null,
  pathKey: (segment: string) => string = windowsPathSegmentKey
): string[] {
  const root = gitBashPath ? resolveGitInstallRoot(gitBashPath) : null
  if (!root) {
    return segments
  }
  const treePrefixes = MSYS_TREES.map(
    (tree) => `${windowsPathSegmentKey(pathWin32.join(root, tree))}\\`
  )
  const isMsys = (segment: string): boolean => {
    const key = `${pathKey(segment)}\\`
    return treePrefixes.some((prefix) => key.startsWith(prefix))
  }
  return [...segments.filter((segment) => !isMsys(segment)), ...segments.filter(isMsys)]
}
