import { lstat, readFile, readdir } from 'node:fs/promises'
import { win32 } from 'node:path'
import { KNOWN_TUI_AGENT_DETECTION_COMMANDS } from '#shared/agent-launch/catalog/tui-agent-detection-commands'
import { portableRoot } from '../../portable/portable-package'

type Inventory = { folder: string; files: string[]; skipped: number }

const extensions = ['.exe', '.cmd', '.bat']
const commands = new Set(
  KNOWN_TUI_AGENT_DETECTION_COMMANDS.flatMap(({ cmd, requiredCommands }) => [
    cmd,
    ...(requiredCommands ?? [])
  ]).map((cmd) => cmd.toLowerCase())
)

function localDirectory(path: string): boolean {
  return /^[a-z]:\\/i.test(path) && !/[;"%\r\n\0]/.test(path)
}

// Only inspect the drop-in folders and their bin children. Reject UNC paths; startup bounds wait time so an offline mapped drive in paths.txt cannot hang launch.
export async function discoverPortableBackends(root: string): Promise<Inventory> {
  const folder = win32.join(root, 'backends')
  const files: string[] = []
  let skipped = 0
  const seen = new Set<string>()
  async function scan(dir: string, configured = false): Promise<void> {
    if (seen.has(dir.toLowerCase())) {
      return
    }
    if (!localDirectory(dir) || seen.size >= 80) {
      skipped++
      return
    }
    seen.add(dir.toLowerCase())
    try {
      const stat = await lstat(dir)
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        skipped++
        return
      }
      const matches = (await readdir(dir, { withFileTypes: true })).filter((entry) => {
        const ext = win32.extname(entry.name).toLowerCase()
        return (
          entry.isFile() &&
          extensions.includes(ext) &&
          commands.has(entry.name.slice(0, -ext.length).toLowerCase())
        )
      })
      if (configured && !matches.length) {
        skipped++
      }
      for (const entry of matches) {
        files.push(win32.join(dir, entry.name))
      }
    } catch (error) {
      if (configured || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        skipped++
      }
    }
  }
  if (!localDirectory(folder)) {
    return { folder, files, skipped: 1 }
  }
  try {
    const stat = await lstat(folder)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      return { folder, files, skipped: 1 }
    }
    const children = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    for (const child of children.slice(0, 32)) {
      const dir = win32.join(folder, child.name)
      await scan(dir)
      await scan(win32.join(dir, 'bin'))
    }
    skipped += Math.max(0, children.length - 32)
    const config = win32.join(folder, 'paths.txt')
    const info = await lstat(config)
    if (!info.isFile() || info.size > 16384) {
      return { folder, files, skipped: skipped + 1 }
    }
    for (const line of (await readFile(config, 'utf8')).split(/\r?\n/)) {
      const value = line.trim()
      if (!value || value.startsWith('#')) {
        continue
      }
      if (/^(?:[\\/]|[a-z]:(?![\\/]))/i.test(value)) {
        skipped++
        continue
      }
      await scan(win32.resolve(root, value), true)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      skipped++
    }
  }
  return { folder, files, skipped }
}

export const portableBackends = portableRoot ? discoverPortableBackends(portableRoot) : null

const PORTABLE_BACKEND_STARTUP_TIMEOUT_MS = 2_000

/** Bounds startup discovery wait so an offline mapped drive in paths.txt cannot block launch. */
export async function waitForPortableBackendsAtStartup(
  timeoutMs = PORTABLE_BACKEND_STARTUP_TIMEOUT_MS
): Promise<Inventory | null> {
  if (!portableBackends) {
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      portableBackends,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

export async function portableBackendVersion(index: number): Promise<string | null> {
  if (!Number.isSafeInteger(index) || index < 0) {
    return null
  }
  const file = (await portableBackends)?.files[index]
  if (!file) {
    return null
  }
  try {
    const { execLocalPreflightCommandOrThrow } =
      await import('../../preflight/preflight-command-exec')
    const result = await execLocalPreflightCommandOrThrow(file, ['--version'], {
      timeoutMs: 5000,
      terminationBarrier: true
    })
    return (
      `${result.stdout}\n${result.stderr}`.match(
        /\bv?(\d+\.\d+(?:\.\d+){0,2}(?:-[\w.-]+)?)\b/i
      )?.[1] ?? null
    )
  } catch {
    return null
  }
}
