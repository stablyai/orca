import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_VERSION,
  orcadArtifactFilenames,
  orcadMobileWebAssetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadStandaloneArtifactFilenames } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import { orcadStandaloneExecutable } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import {
  COMPAT_SERVER_TARGETS,
  SERVER_TARGETS
} from '../../../shared/node-runtime/node-runtime-pin'

/** Hash installed bytes in the build's order; a version marker is not proof of delivery. */
export async function readOrcadArtifactIdentity(directory: string): Promise<string> {
  const hash = createHash('sha256')
  for (const filename of await listOrcadArtifactFilenames(directory)) {
    for await (const chunk of createReadStream(join(directory, filename))) {
      hash.update(chunk)
    }
  }
  return `${ORCAD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}

const targetSchema = z.enum([...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS])

/** The required installed files, in build order, for the slot's own target. */
export async function listOrcadArtifactFilenames(directory: string): Promise<string[]> {
  const pathExists = (filename: string): Promise<boolean> =>
    access(join(directory, filename)).then(
      () => true,
      () => false
    )
  const target = targetSchema.parse(
    (await readFile(join(directory, ORCAD_SERVER_TARGET_FILENAME), 'utf8')).trim()
  )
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
