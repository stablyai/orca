import { lstat, readlink } from 'node:fs/promises'
import { win32 } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexDatedRolloutRelativePath } from './codex-session-resume-home'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { readCodexRolloutSessionMetaId } from '../rollouts/codex-rollout-session-meta'

export const CODEX_WINDOWS_RESTART_REFUSED = 'codex_windows_restart_unverified'

function windowsDrivePath(path: string): string | null {
  const plain = path.replace(/^\\\\\?\\/, '').replace(/\//g, '\\')
  if (
    !/^[A-Za-z]:\\/.test(plain) ||
    /[:<>"|?*\x00-\x1f]/.test(plain.slice(2)) ||
    plain.split('\\').some((part) => /[. ]$/.test(part))
  ) {
    return null
  }
  return plain
}

// Walk non-following stats so a link to a UNC path cannot wake a WSL distro.
async function resolveDriveDirectory(path: string, linksLeft = 16): Promise<string | null> {
  const drivePath = windowsDrivePath(path)
  if (!drivePath || linksLeft === 0) {
    return null
  }
  let directory = win32.parse(drivePath).root
  const parts = drivePath.slice(directory.length).split('\\').filter(Boolean)
  for (const [index, part] of parts.entries()) {
    const next = win32.join(directory, part)
    const entry = await lstat(next)
    if (entry.isSymbolicLink()) {
      const link = await readlink(next)
      const target = win32.isAbsolute(link) ? link : win32.resolve(directory, link)
      const localTarget = windowsDrivePath(target)
      return localTarget
        ? resolveDriveDirectory(win32.join(localTarget, ...parts.slice(index + 1)), linksLeft - 1)
        : null
    }
    if (!entry.isDirectory()) {
      return null
    }
    directory = next
  }
  return directory
}

async function existingRollout(path: string) {
  const plain = path.replace(/\.zst$/, '')
  for (const candidate of [plain, `${plain}.zst`]) {
    const entry = await lstat(candidate, { bigint: true }).catch((error: unknown) => {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      return null
    })
    if (entry !== null) {
      return entry.isFile() && entry.ino !== 0n
        ? { path: candidate, identity: `${entry.dev}:${entry.ino}:${entry.birthtimeNs}` }
        : null
    }
  }
  return null
}

export async function proveWindowsCodexRestartRollout(args: {
  sessionId: string
  transcriptPath: string | undefined
  trustedHomes: readonly string[]
  targetHome: string
}): Promise<{ path: string; identity: string } | null> {
  const locator = windowsDrivePath(args.transcriptPath ?? '')
  if (!locator || parseCodexRolloutThreadId(locator)?.threadId !== args.sessionId.toLowerCase()) {
    return null
  }

  try {
    const targetHome = windowsDrivePath(args.targetHome)
    if (!targetHome) {
      return null
    }
    const targetRoot = await resolveDriveDirectory(win32.join(targetHome, 'sessions'))
    if (!targetRoot) {
      return null
    }
    const roots = new Set([targetRoot, win32.join(targetHome, 'sessions')])
    for (const home of args.trustedHomes) {
      const localHome = windowsDrivePath(home)
      if (localHome) {
        roots.add(win32.join(localHome, 'sessions'))
      }
    }
    for (const root of roots) {
      const tail = codexDatedRolloutRelativePath(root, locator)
      if (!tail) {
        continue
      }
      const sourceRoot = await resolveDriveDirectory(root)
      const locatorRoot = await resolveDriveDirectory(locator.slice(0, -tail.length - 1))
      if (!sourceRoot || !locatorRoot) {
        return null
      }
      const [source, input, target] = await Promise.all(
        [sourceRoot, locatorRoot, targetRoot].map((directory) => rolloutBelowRoot(directory, tail))
      )
      if (
        !source ||
        input?.identity !== source.identity ||
        target?.identity !== source.identity ||
        source.path.endsWith('.zst') !== target.path.endsWith('.zst') ||
        (await readCodexRolloutSessionMetaId(source.path))?.toLowerCase() !==
          args.sessionId.toLowerCase()
      ) {
        return null
      }
      return target
    }
  } catch {
    return null
  }
  return null
}

async function rolloutBelowRoot(root: string, tail: string) {
  const [year, month, day, filename] = tail.split('/')
  for (const segment of [year, month, day]) {
    root = win32.join(root, segment)
    if (!(await lstat(root)).isDirectory()) {
      return null
    }
  }
  return existingRollout(win32.join(root, filename))
}
