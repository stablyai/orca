import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isNodeRuntimeTarget,
  type NodeRuntimeTarget
} from '../../../shared/node-runtime/node-runtime-pin'
import { ORCAD_SERVER_TARGET_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { RemoteInstallTransport } from './remote-install-transport'
import { probeLinuxLibc, type GlibcVersion } from '../../node-runtime/linux-libc-probe'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

type OrcadDeploymentTargetFacts = {
  /** `linux-<arch>-<libc>` or `<os>-<arch>`; a host arch/libc pair may have no pinned runtime. */
  target: string
  /** The host's glibc, when the libc probe printed one; null on musl and non-Linux hosts. */
  glibc: GlibcVersion | null
}

export async function resolveOrcadDeploymentTargetFacts(options: {
  conn: RemoteInstallTransport
  host: RemoteHostPlatform
  signal?: AbortSignal
  exec?: (command: string) => Promise<string>
}): Promise<OrcadDeploymentTargetFacts> {
  const { host } = options
  if (host.os !== 'linux') {
    return { target: `${host.os}-${host.arch}`, glibc: null }
  }
  const exec =
    options.exec ??
    ((command: string) => execCommand(options.conn, command, { signal: options.signal }))
  const { libc, glibc } = await probeLinuxLibc(exec)
  return {
    target: `linux-${host.arch}-${libc}`,
    glibc
  }
}

/** Read the assembled bundle's recorded runtime target, including compatibility builds. */
export async function readOrcadBundleTarget(localOrcadDir: string): Promise<NodeRuntimeTarget> {
  const recorded = (
    await readFile(join(localOrcadDir, ORCAD_SERVER_TARGET_FILENAME), 'utf8')
  ).trim()
  if (!isNodeRuntimeTarget(recorded)) {
    throw new Error(`The orcad bundle names no known server target: ${recorded}`)
  }
  return recorded
}
