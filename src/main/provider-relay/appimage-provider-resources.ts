import { constants } from 'node:fs'
import { access, lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openDirectory } from '../../shared/open-directory'
import { keepAppImageForProviderSpawn } from '../cli/appimage/appimage-extraction-pruning'
import { runningAppImageCopy } from '../cli/appimage/appimage-running-copy'
import type { ProviderRelaySpawnSpec } from '../daemon/protocol/daemon-provider-relay-protocol'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'

async function copiedFile(root: string, relative: string): Promise<string> {
  const path = join(root, 'resources', relative)
  const [resolved, file, cache] = await Promise.all([
    realpath(path),
    lstat(path),
    lstat(dirname(dirname(root)))
  ])
  if (resolved !== path || !file.isFile()) {
    throw new Error('Incomplete AppImage copy')
  }
  // A public cache cannot protect a writable resource between verification and launch.
  if ((cache.mode & 0o077) !== 0) {
    for (let part = path; part !== root; part = dirname(part)) {
      const entry = part === path ? file : await lstat(part)
      if (
        entry.uid !== process.getuid?.() ||
        (entry.mode & 0o022) !== 0 ||
        entry.isSymbolicLink()
      ) {
        throw new Error('Untrusted AppImage resource')
      }
    }
  }
  return path
}

async function bytes(path: string, limit: number): Promise<Buffer> {
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    return await readLocalFileBounded(handle, limit, stats.size)
  } finally {
    await handle.close()
  }
}

// APPIMAGE may have been replaced by a same-version build before startup opened it.
async function matchingResource(root: string, relative: string): Promise<string> {
  const copied = await copiedFile(root, relative)
  const [original, candidate] = await Promise.all(
    [join(process.resourcesPath, relative), copied].map((path) => bytes(path, 256 * 1024))
  )
  if (!original.equals(candidate)) {
    throw new Error('AppImage resource differs from the running build')
  }
  return copied
}

async function sameVersion(root: string, version: string): Promise<boolean> {
  const stamp = await copiedFile(root, 'app.asar.unpacked/out/package.json')
  const manifest: unknown = JSON.parse((await bytes(stamp, 64 * 1024)).toString('utf8'))
  return (
    typeof manifest === 'object' &&
    manifest !== null &&
    'version' in manifest &&
    manifest.version === version
  )
}

async function onlyEntries(path: string, ...expected: string[]): Promise<void> {
  for await (const entry of await openDirectory(path)) {
    if (!expected.includes(entry.name)) {
      throw new Error('Unexpected file in AppImage plugin')
    }
  }
}

async function pluginArgs(root: string, args: string[]): Promise<string[]> {
  const mounted = join(process.resourcesPath, 'native-chat-visuals')
  const copied = join(root, 'resources/native-chat-visuals')
  const original = `--plugin-dir=${mounted}`
  const end = args.indexOf('--')
  const bundled = (arg: string, i: number) =>
    (end === -1 || i < end) &&
    (arg === original || (args[i - 1] === '--plugin-dir' && arg === mounted))
  if (!args.some(bundled)) {
    return args
  }
  try {
    await Promise.all([
      matchingResource(root, 'native-chat-visuals/.claude-plugin/plugin.json'),
      matchingResource(root, 'native-chat-visuals/skills/orca-chat-visuals/SKILL.md')
    ])
    await Promise.all([
      onlyEntries(copied, '.claude-plugin', 'skills'),
      onlyEntries(join(copied, '.claude-plugin'), 'plugin.json'),
      onlyEntries(join(copied, 'skills'), 'orca-chat-visuals'),
      onlyEntries(join(copied, 'skills/orca-chat-visuals'), 'SKILL.md')
    ])
    return args.map((arg, i) => {
      if (!bundled(arg, i)) {
        return arg
      }
      return arg === original ? `--plugin-dir=${copied}` : copied
    })
  } catch {
    return args
  }
}

/** The relay outlives the window and its FUSE mount, even when an older daemon owns the agent. */
export async function applyAppImageProviderResources(
  spec: ProviderRelaySpawnSpec,
  version: string
): Promise<void> {
  try {
    const dir = await runningAppImageCopy()
    if (!dir || !(await sameVersion(dir, version))) {
      return
    }
    const owner = await matchingResource(dir, 'bin/orca-provider-exec')
    await access(owner, constants.X_OK)
    await keepAppImageForProviderSpawn(dir)
    spec.ownerExecutable = owner
    spec.args = await pluginArgs(dir, spec.args)
  } catch {
    // An incomplete or unusable extraction must not prevent the original mounted launch.
  }
}
