import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_VERSION,
  orcadArtifactFilenames
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { orcadStandaloneArtifactFilenames } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'
import { readOrcadMobileWebAssetFilenames } from './orcad-mobile-web-bundle.mjs'
import { readOrcadPageAssetFilenames } from './orcad-web-client-bundle.mjs'

/** The runtime enters through `.runtime-node`'s executableSha256 string, never its bytes (design D2). */
export function computeOrcadFullVersion(
  artifactDir,
  { target, agentBrowserFilename, standalone = false }
) {
  const hash = createHash('sha256')
  const filenames = standalone
    ? orcadStandaloneArtifactFilenames(
        target,
        existsSync(join(artifactDir, ORCAD_MOBILE_WEB_MANIFEST))
          ? readOrcadMobileWebAssetFilenames(artifactDir)
          : null
      )
    : orcadArtifactFilenames(target, readOrcadPageAssetFilenames(artifactDir))
  for (const filename of filenames) {
    const artifactPath = join(artifactDir, filename)
    if (!existsSync(artifactPath)) {
      const manifestFile = standalone
        ? 'src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'
        : 'src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
      throw new Error(
        `orcad declares ${filename} in ${standalone ? 'STANDALONE_COMMON_FILES' : 'ORCAD_ARTIFACTS'} ` +
          `but never emitted it. Add the build step, or drop it from ${manifestFile}.`
      )
    }
    hash.update(readFileSync(artifactPath))
  }
  if (agentBrowserFilename && existsSync(join(artifactDir, agentBrowserFilename))) {
    hash.update(readFileSync(join(artifactDir, agentBrowserFilename)))
  }
  return `${ORCAD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}
