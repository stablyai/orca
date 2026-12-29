import { readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pinnedNodeRuntimeAsset } from '#shared/node-runtime/node-runtime-pin'
import {
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME,
  ORCAD_VERSION_FILENAME
} from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { materializeCachedNodeRuntime } from '../node-runtime/pinned-runtime-materializer'
import { materializeOrcadArtifact } from '../orcad/artifact-slots/orcad-artifact-materializer'
import { OrcadArtifactsUnavailableError } from '../orcad/diagnostics/orcad-host-unavailable'
import { downloadAndExtractOrcadRelease } from '../orcad/updates/orcad-release-archive'
import { resolveOrcadReleaseTarget } from '../orcad/updates/orcad-release-source'
import type { ContainerRunSpec } from './container-run-args'
import { pathExists } from './container-tool'

const TARGET = 'linux-arm64-glibc'

export type ContainerServer = ContainerRunSpec['server'] & { version: string }

/** The Linux server that this app contains. A development build has none, so it uses a released one. */
export async function readContainerServer(userDataPath: string): Promise<ContainerServer> {
  let serverDir: string
  try {
    serverDir = await materializeOrcadArtifact(TARGET)
  } catch (error) {
    if (error instanceof OrcadArtifactsUnavailableError) {
      return readReleasedServer(userDataPath)
    }
    throw error
  }
  const node = await materializeCachedNodeRuntime(TARGET, join(userDataPath, 'orcad-artifacts'), {})
  return {
    version: basename(serverDir),
    serverDir,
    nodeDir: dirname(node),
    nodeName: basename(node),
    nodeSha256: pinnedNodeRuntimeAsset(TARGET).executableSha256
  }
}

let download: Promise<void> | null = null

// shortcut: keeps the first download forever; delete the folder when development needs a newer server.
async function readReleasedServer(userDataPath: string): Promise<ContainerServer> {
  const folder = join(userDataPath, 'container-server')
  if (!(await pathExists(folder))) {
    download ??= downloadServer(userDataPath, folder).finally(() => {
      download = null
    })
    await download
  }
  const serverDir = join(folder, 'orcad')
  const readMarker = async (name: string): Promise<string> =>
    (await readFile(join(serverDir, name), 'utf8')).trim()
  const nodeSha256 = await readMarker(ORCAD_NODE_RUNTIME_MARKER_FILENAME)
  const node = join(
    folder,
    ORCAD_RUNTIMES_DIRNAME,
    `${ORCAD_NODE_RUNTIME_DIR_PREFIX}${nodeSha256}`,
    ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE
  )
  return {
    version: await readMarker(ORCAD_VERSION_FILENAME),
    serverDir,
    nodeDir: dirname(node),
    nodeName: basename(node),
    nodeSha256
  }
}

async function downloadServer(userDataPath: string, folder: string): Promise<void> {
  const latest = await resolveOrcadReleaseTarget({ arch: 'arm64' })
  if (!latest.available) {
    throw new Error('Orca could not find a released Linux server to download.')
  }
  const { stagingDir, topDir } = await downloadAndExtractOrcadRelease({
    userDataPath,
    release: latest.release
  })
  try {
    await rename(topDir, folder)
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}
