import { access, constants, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  orcadNodeRuntimeRelativePath
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'

/** A directory or link left in a file's place cannot run. */
export const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (entry) => entry.isFile(),
    () => false
  )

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
  const runnable =
    (await isFile(runtime)) &&
    (await access(runtime, constants.X_OK).then(
      () => true,
      () => false
    ))
  return runnable ? { runtime, nodeSha256 } : null
}
