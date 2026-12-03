import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ORCAD_VERSION,
  orcadArtifactFilenames
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { orcadStandaloneArtifactFilenames } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'
import {
  ORCAD_BROWSER_DRIVER_DIRNAME,
  orcadAgentBrowserTargetName
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-agent-browser-name.ts'
import { readOrcadMobileWebAssetFilenames } from './orcad-mobile-web-bundle.mjs'

/** The runtime enters through `.runtime-node`'s executableSha256 string, never its bytes (design D2). */
export function computeOrcadFullVersion(
  artifactDir,
  { target, agentBrowserFilename = orcadAgentBrowserTargetName(target), standalone = false }
) {
  const hash = createHash('sha256')
  const filenames = standalone
    ? orcadStandaloneArtifactFilenames(target, readOrcadMobileWebAssetFilenames(artifactDir))
    : orcadArtifactFilenames(target, readOrcadMobileWebAssetFilenames(artifactDir))
  for (const filename of filenames) {
    const artifactPath = join(artifactDir, filename)
    if (!existsSync(artifactPath)) {
      throw new Error(
        `orcad declares ${filename} in ORCAD_ARTIFACTS but never emitted it. Add the build ` +
          'step, or drop it from src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts.'
      )
    }
    hash.update(readFileSync(artifactPath))
  }
  const browser =
    agentBrowserFilename &&
    [
      join(artifactDir, ORCAD_BROWSER_DRIVER_DIRNAME, agentBrowserFilename),
      join(artifactDir, agentBrowserFilename)
    ].find(existsSync)
  if (browser) {
    hash.update(readFileSync(browser))
  }
  return `${ORCAD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}
