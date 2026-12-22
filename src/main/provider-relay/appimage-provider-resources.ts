import { constants } from 'node:fs'
import { access, lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForAppImageProviderCopy } from '../cli/appimage/appimage-copy-pre-extraction'
import { runningAppImageCopy } from '../cli/appimage/appimage-running-copy'
import type { ProviderRelaySpawnSpec } from '../daemon/protocol/daemon-provider-relay-protocol'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'

async function copiedFile(root: string, relative: string): Promise<string> {
  const path = join(root, 'resources', relative)
  if ((await realpath(path)) !== path || !(await lstat(path)).isFile()) {
    throw new Error('Incomplete AppImage copy')
  }
  return path
}

async function sameVersion(root: string, version: string): Promise<boolean> {
  const stamp = await copiedFile(root, 'app.asar.unpacked/out/package.json')
  const { handle, stats } = await openLocalRegularFile(stamp)
  try {
    const data = await readLocalFileBounded(handle, 64 * 1024, stats.size)
    const manifest: unknown = JSON.parse(data.toString('utf8'))
    return (
      typeof manifest === 'object' &&
      manifest !== null &&
      'version' in manifest &&
      manifest.version === version
    )
  } finally {
    await handle.close()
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
      copiedFile(root, 'native-chat-visuals/.claude-plugin/plugin.json').then((path) =>
        access(path, constants.R_OK)
      ),
      copiedFile(root, 'native-chat-visuals/skills/orca-chat-visuals/SKILL.md').then((path) =>
        access(path, constants.R_OK)
      )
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
  await waitForAppImageProviderCopy()
  try {
    const dir = await runningAppImageCopy()
    if (!dir || !(await sameVersion(dir, version))) {
      return
    }
    const owner = await copiedFile(dir, 'bin/orca-provider-exec')
    await access(owner, constants.X_OK)
    spec.ownerExecutable = owner
    spec.args = await pluginArgs(dir, spec.args)
  } catch {
    // An incomplete or unusable extraction must not prevent the original mounted launch.
  }
}
