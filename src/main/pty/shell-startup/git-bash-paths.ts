import { win32 as pathWin32 } from 'node:path'
import { isWindowsGitBashShell } from '../../../shared/shell/launch/windows-terminal-shell'

function readEnv(env: NodeJS.ProcessEnv, names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]
    if (value) {
      return value
    }
  }
  return undefined
}

function normalizePathSegment(segment: string): string {
  const trimmed = segment.trim()
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed
}

function pushCandidate(
  candidates: string[],
  seen: Set<string>,
  candidate: string | undefined
): void {
  if (!candidate) {
    return
  }
  const normalized = pathWin32.normalize(candidate)
  const key = normalized.toLowerCase()
  if (!seen.has(key)) {
    seen.add(key)
    candidates.push(normalized)
  }
}

export function getGitBashCandidatePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const roots = [
    readEnv(env, ['ProgramFiles', 'PROGRAMFILES']),
    readEnv(env, ['ProgramW6432', 'PROGRAMW6432']),
    readEnv(env, ['ProgramFiles(x86)', 'PROGRAMFILES(X86)']),
    readEnv(env, ['LOCALAPPDATA', 'LocalAppData'])
  ]

  for (const root of roots) {
    if (!root) {
      continue
    }
    pushCandidate(candidates, seen, pathWin32.join(root, 'Git', 'bin', 'bash.exe'))
    pushCandidate(candidates, seen, pathWin32.join(root, 'Git', 'usr', 'bin', 'bash.exe'))
    pushCandidate(candidates, seen, pathWin32.join(root, 'Programs', 'Git', 'bin', 'bash.exe'))
    pushCandidate(
      candidates,
      seen,
      pathWin32.join(root, 'Programs', 'Git', 'usr', 'bin', 'bash.exe')
    )
  }
  // Scoop puts only its shims dir on PATH and records the real root here.
  const gitInstallRoot = readEnv(env, ['GIT_INSTALL_ROOT'])
  if (gitInstallRoot) {
    pushCandidate(candidates, seen, pathWin32.join(gitInstallRoot, 'bin', 'bash.exe'))
  }

  const pathValue = readEnv(env, ['Path', 'PATH'])
  if (pathValue) {
    for (const rawSegment of pathValue.split(pathWin32.delimiter)) {
      const segment = normalizePathSegment(rawSegment)
      if (!segment) {
        continue
      }
      const directBashCandidate = pathWin32.join(segment, 'bash.exe')
      if (isGitForWindowsBashPath(directBashCandidate)) {
        pushCandidate(candidates, seen, directBashCandidate)
      }

      const basename = pathWin32.basename(segment).toLowerCase()
      const parent = pathWin32.dirname(segment)
      const parentBasename = pathWin32.basename(parent).toLowerCase()
      if (basename === 'cmd' && (parentBasename === 'git' || parentBasename === 'portablegit')) {
        pushCandidate(candidates, seen, pathWin32.join(parent, 'bin', 'bash.exe'))
        pushCandidate(candidates, seen, pathWin32.join(parent, 'usr', 'bin', 'bash.exe'))
      } else if (basename === 'shims' && parentBasename === 'scoop') {
        const scoopGitRoot = pathWin32.join(parent, 'apps', 'git', 'current')
        pushCandidate(candidates, seen, pathWin32.join(scoopGitRoot, 'bin', 'bash.exe'))
      } else if (basename === 'git' || basename === 'portablegit') {
        pushCandidate(candidates, seen, pathWin32.join(segment, 'bin', 'bash.exe'))
        pushCandidate(candidates, seen, pathWin32.join(segment, 'usr', 'bin', 'bash.exe'))
      }
    }
  }

  return candidates
}

// Scoop installs Git as `apps\git\<version>` under its root and links `apps\git\current` to it.
const GIT_FOR_WINDOWS_ROOT = String.raw`(?:^|\\)(?:git|portablegit|apps\\git\\(?:current|\d[^\\]*))`
const GIT_FOR_WINDOWS_BASH_PATTERN = new RegExp(
  String.raw`${GIT_FOR_WINDOWS_ROOT}(?:\\usr)?\\bin\\bash\.exe$`
)
export const GIT_FOR_WINDOWS_BASH_LAUNCHER_PATTERN = new RegExp(
  String.raw`${GIT_FOR_WINDOWS_ROOT}\\bin\\bash\.exe$`
)

export function isGitForWindowsBashPath(shellPath: string): boolean {
  return GIT_FOR_WINDOWS_BASH_PATTERN.test(pathWin32.normalize(shellPath).toLowerCase())
}

export function isWindowsGitBashShellPath(shellPath: string): boolean {
  return isGitForWindowsBashPath(shellPath)
}

/** Distinguish Git for Windows install roots from Cygwin/MSYS2 using Git-specific launchers. */
export const GIT_FOR_WINDOWS_ROOT_MARKERS = [
  ['usr', 'bin', 'bash.exe'],
  ['cmd', 'git.exe'],
  ['git-bash.exe']
] as const

export type BashLauncherLexicalCheck =
  | { kind: 'known'; isLauncher: boolean }
  | { kind: 'check-root'; installRoot: string; key: string }

export function classifyGitForWindowsBashLauncher(shellPath: string): BashLauncherLexicalCheck {
  const normalized = pathWin32.normalize(shellPath)
  const key = normalized.toLowerCase()
  if (GIT_FOR_WINDOWS_BASH_LAUNCHER_PATTERN.test(key)) {
    return { kind: 'known', isLauncher: true }
  }
  const binDirectory = pathWin32.dirname(normalized)
  if (
    pathWin32.basename(normalized).toLowerCase() !== 'bash.exe' ||
    pathWin32.basename(binDirectory).toLowerCase() !== 'bin'
  ) {
    return { kind: 'known', isLauncher: false }
  }
  // `usr\bin\bash.exe` lands here too, and is refused because no install root sits inside `usr`.
  return { kind: 'check-root', installRoot: pathWin32.dirname(binDirectory), key }
}

export type GitBashShellRequest =
  | { kind: 'none' }
  | { kind: 'default' }
  | { kind: 'explicit'; candidate: string }

export function classifyWindowsGitBashShellRequest(shell: string): GitBashShellRequest {
  const trimmed = shell.trim()
  if (!trimmed) {
    return { kind: 'none' }
  }
  if (isWindowsGitBashShell(trimmed)) {
    return { kind: 'default' }
  }
  // Accept both spellings used by resolveWindowsShellStartupFamily so launch and quoting agree.
  const shellBasename = pathWin32.basename(trimmed).toLowerCase()
  if (shellBasename !== 'bash.exe' && shellBasename !== 'bash') {
    return { kind: 'none' }
  }
  if (pathWin32.isAbsolute(trimmed) || trimmed.includes('\\') || trimmed.includes('/')) {
    const candidate = shellBasename === 'bash' ? `${trimmed}.exe` : trimmed
    return isGitForWindowsBashPath(candidate) ? { kind: 'explicit', candidate } : { kind: 'none' }
  }
  return { kind: 'default' }
}

export function isPotentialWindowsGitBashShell(shell: string): boolean {
  return classifyWindowsGitBashShellRequest(shell).kind !== 'none'
}
