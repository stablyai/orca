import { readdir, readlink, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { runProcess } from '@orca/process-host'

type TemporaryProcessReferences = { directories: string[]; commands: string[] }

async function processReferences(): Promise<TemporaryProcessReferences | null> {
  const args = await runProcess({
    program: 'ps',
    args: ['-eo', 'args='],
    timeoutMs: 5_000,
    maxOutputBytes: 8 * 1024 * 1024,
    terminationBarrier: true
  })
  if (args.code !== 0 || args.timedOut || args.outputTruncated) {
    return null
  }
  const commands = args.stdout.split('\n')
  if (process.platform === 'darwin') {
    const result = await runProcess({
      program: '/usr/sbin/lsof',
      args: ['-nP', '-d', 'cwd', '-F0pn'],
      timeoutMs: 5_000,
      maxOutputBytes: 8 * 1024 * 1024,
      terminationBarrier: true
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      return null
    }
    const directories = result.stdout
      .split('\0')
      .map((field) => (field.startsWith('\n') ? field.slice(1) : field))
      .filter((field) => field.startsWith('n/'))
      .map((field) => field.slice(1))
    return directories.length > 0 ? { directories, commands } : null
  }
  if (process.platform !== 'linux') {
    return null
  }
  const directories: string[] = []
  for (const entry of await readdir('/proc', { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) {
      continue
    }
    const path = `/proc/${entry.name}`
    try {
      if ((await stat(path)).uid === process.getuid?.()) {
        directories.push(await readlink(`${path}/cwd`))
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        (error.code !== 'ENOENT' && error.code !== 'ESRCH')
      ) {
        return null
      }
    }
  }
  return directories.length > 0 ? { directories, commands } : null
}

function contains(root: string, path: string): boolean {
  const part = relative(root, path)
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
}

/** Command arguments can contain secrets: this snapshot is never logged or persisted. */
export function createTemporaryGeneratedOutputGate(
  options: { cacheMs?: number } = {}
): (sessionKey: string, checkoutPath: string, outputPath: string) => Promise<boolean | null> {
  let snapshot: { at: number; read: Promise<TemporaryProcessReferences | null> } | undefined
  return async (_sessionKey, checkoutPath, currentPath) => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      return null
    }
    const root = await realpath(checkoutPath).catch(() => realpath(currentPath).catch(() => null))
    if (!root) {
      return null
    }
    if (!snapshot || Date.now() - snapshot.at >= (options.cacheMs ?? 1_000)) {
      snapshot = { at: Date.now(), read: processReferences().catch(() => null) }
    }
    const references = await snapshot.read
    if (!references) {
      return null
    }
    return (
      !references.directories.some(
        (path) => contains(root, path) || contains(resolve(checkoutPath), path)
      ) &&
      !references.commands.some(
        (command) => command.includes(root) || command.includes(resolve(checkoutPath))
      )
    )
  }
}
