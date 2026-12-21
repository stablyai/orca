#!/usr/bin/env node
import { accessSync, constants, existsSync, lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

function isExecutable(filePath, platform, access = accessSync) {
  if (platform === 'win32') {
    return true
  }

  try {
    access(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function quoteWindowsArg(value) {
  return `"${value.replace(/"/g, '""')}"`
}

// Normalize Git Bash ORCA_WORKTREE_PATH (/c/...) before feeding cmd.exe/native executable.
function posixShellPathToNativeWindowsPath(value) {
  const driveMatch = value.match(/^\/([A-Za-z])\/(.*)$/)
  if (driveMatch) {
    return `${driveMatch[1].toUpperCase()}:\\${driveMatch[2].replace(/\//g, '\\')}`
  }
  return value
}

function spawnOptionalSetup(spawn, setupPath, worktreePath, platform, env) {
  if (platform === 'win32') {
    const nativeWorktreePath = posixShellPathToNativeWindowsPath(worktreePath)
    spawn(
      env.ComSpec || 'cmd.exe',
      [
        '/d',
        '/s',
        '/c',
        `call ${quoteWindowsArg(setupPath)} ${quoteWindowsArg(nativeWorktreePath)}`
      ],
      {
        stdio: 'inherit',
        windowsVerbatimArguments: true
      }
    )
    return
  }

  spawn(setupPath, [worktreePath], {
    stdio: 'inherit'
  })
}

export function runInternalDevSetup({
  env = process.env,
  cwd = process.cwd(),
  platform = process.platform,
  exists = existsSync,
  access = accessSync,
  spawn = spawnSync
} = {}) {
  const setupPath = env.ORCA_INTERNAL_DEV_SETUP?.trim()
  if (!setupPath || !exists(setupPath) || !isExecutable(setupPath, platform, access)) {
    return 0
  }

  // Optional local accelerator must not block workspace creation or normal dependency install.
  spawnOptionalSetup(spawn, setupPath, env.ORCA_WORKTREE_PATH || cwd, platform, env)

  return 0
}

/** `pnpm install` runs next and would rewrite another checkout through such a link. */
function removeForeignNodeModules(workspace) {
  const modules = join(workspace, 'node_modules')
  if (!lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return
  }
  if (existsSync(modules)) {
    const path = relative(realpathSync(workspace), realpathSync(modules))
    if (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
      return
    }
  }
  unlinkSync(modules)
  console.warn(`Removed a node_modules link that left this checkout: ${modules}`)
}

if (process.argv[1] && resolve(import.meta.filename) === resolve(process.argv[1])) {
  const code = runInternalDevSetup()
  removeForeignNodeModules(process.cwd())
  process.exit(code)
}
