import { access, constants, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME,
  orcadNodeRuntimeRelativePath
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { hasCompleteNodeCli } from '../../../../shared/remote-runtime/serve-supervisor/orcad-node-cli'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'

/** A directory or link left in a file's place cannot run. */
export const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (entry) => entry.isFile(),
    () => false
  )

export const isExecutableFile = async (path: string): Promise<boolean> =>
  (await isFile(path)) &&
  (await access(path, constants.X_OK).then(
    () => true,
    () => false
  ))

/** The executable a slot's (or the base tarball's) runtime marker names, when it is really there. */
export async function pinnedNodeRuntime(
  options: { host: RemoteHostPlatform },
  dir: string
): Promise<{ runtime: string; nodeSha256: string } | null> {
  const nodeSha256 = (
    await readFile(join(dir, ORCAD_NODE_RUNTIME_MARKER_FILENAME), 'utf8').catch(() => '')
  ).trim()
  if (!/^[a-f0-9]{64}$/u.test(nodeSha256)) {
    return null
  }
  const target = `${options.host.os}-${options.host.arch}`
  const runtime = join(dir, ...orcadNodeRuntimeRelativePath(target, nodeSha256))
  return (await isExecutableFile(runtime)) ? { runtime, nodeSha256 } : null
}

export type ResolvedSlotRuntime = {
  isStandalone: boolean
  runtime: string
  entry: string
  launcherEntry: string
  nodeSha256: string | null
}

/** Resolves either a standalone Bun `orcad` binary or a Node slot's pinned Node runtime. */
export async function resolveOrcadSlotRuntime(
  options: { host: RemoteHostPlatform },
  dir: string
): Promise<ResolvedSlotRuntime | null> {
  const standalone = join(dir, ORCAD_STANDALONE_POSIX_EXECUTABLE)
  if (await isExecutableFile(standalone)) {
    if (!(await hasCompleteNodeCli(dir, true))) {
      return null
    }
    return {
      isStandalone: true,
      runtime: standalone,
      entry: '',
      launcherEntry: '',
      nodeSha256: null
    }
  }
  const pinned = await pinnedNodeRuntime(options, dir)
  if (!pinned || !(await hasCompleteNodeCli(dir))) {
    return null
  }
  return {
    isStandalone: false,
    runtime: pinned.runtime,
    entry: join(dir, ORCAD_SERVER_ENTRY_FILENAME),
    launcherEntry: join(dir, ORCAD_LAUNCHER_FILENAME),
    nodeSha256: pinned.nodeSha256
  }
}
