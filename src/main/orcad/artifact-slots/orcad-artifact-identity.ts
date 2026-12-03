import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_VERSION,
  ORCAD_VERSION_FILENAME,
  orcadArtifactFilenames,
  orcadMobileWebAssetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneArtifactFilenames } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import { orcadStandaloneExecutable } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import {
  ORCAD_BROWSER_DRIVER_DIRNAME,
  orcadAgentBrowserTargetName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import { isNodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'

/** Hash installed bytes in the build's order; a version marker is not proof of delivery. */
export async function readOrcadArtifactIdentity(directory: string): Promise<string> {
  const hash = createHash('sha256')
  for (const filename of await listOrcadArtifactFilenames(directory)) {
    for await (const chunk of createReadStream(join(directory, filename))) {
      hash.update(chunk)
    }
  }
  const coreVersion = `${ORCAD_VERSION}+${hash.copy().digest('hex').slice(0, 12)}`
  // A browser supplied later must not change the identity of a browser-free installation.
  if (
    (await readFile(join(directory, ORCAD_VERSION_FILENAME), 'utf8').catch(() => '')).trim() ===
    coreVersion
  ) {
    return coreVersion
  }
  const target = (await readFile(join(directory, ORCAD_SERVER_TARGET_FILENAME), 'utf8')).trim()
  if (isNodeRuntimeTarget(target)) {
    const name = orcadAgentBrowserTargetName(target)
    for (const relative of [join(ORCAD_BROWSER_DRIVER_DIRNAME, name), name]) {
      const path = join(directory, relative)
      if (
        await access(path).then(
          () => true,
          () => false
        )
      ) {
        for await (const chunk of createReadStream(path)) {
          hash.update(chunk)
        }
        break
      }
    }
  }
  return `${ORCAD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}

/** The required installed files, in build order, for the slot's own target. */
export async function listOrcadArtifactFilenames(directory: string): Promise<string[]> {
  const pathExists = (filename: string): Promise<boolean> =>
    access(join(directory, filename)).then(
      () => true,
      () => false
    )
  const target = (await readFile(join(directory, ORCAD_SERVER_TARGET_FILENAME), 'utf8')).trim()
  if (!isNodeRuntimeTarget(target)) {
    throw new Error(`The orcad bundle names no known server target: ${target}`)
  }
  const standaloneBin = orcadStandaloneExecutable(target)
  const standalone = await pathExists(standaloneBin)
  if (standalone && !(await pathExists(ORCAD_MOBILE_WEB_MANIFEST))) {
    // Local standalone bootstrap builds can be built before the web bundle.
    const exeSuffix = target.startsWith('win32-') ? '.exe' : ''
    const candidates = [
      standaloneBin,
      `bin/orca-terminal-host${exeSuffix}`,
      `bin/orca-sidecar${exeSuffix}`
    ]
    const present = await Promise.all(candidates.map(pathExists))
    return candidates.filter((_, index) => present[index])
  }
  const assets = orcadMobileWebAssetFilenames(
    await readFile(join(directory, ORCAD_MOBILE_WEB_MANIFEST), 'utf8')
  )
  return standalone
    ? orcadStandaloneArtifactFilenames(target, assets)
    : orcadArtifactFilenames(target, assets)
}
