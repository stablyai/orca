import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_VERSION,
  orcadArtifactFilenames,
  orcadMobileWebAssetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  COMPAT_SERVER_TARGETS,
  SERVER_TARGETS
} from '../../../shared/node-runtime/node-runtime-pin'
import { orcadAgentBrowserNativeName } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'

/**
 * Hash installed bytes in the build's order; a version marker is not proof of delivery. Required
 * files only: desktops on one release ship the same server but not always the optional browser
 * driver, and one that lacks it must not read as another build (#45450). The template manifest's
 * digest still verifies a driver that is delivered.
 */
export async function readOrcadArtifactIdentity(directory: string): Promise<string> {
  const hash = createHash('sha256')
  for (const filename of await listOrcadRequiredArtifactFilenames(directory)) {
    for await (const chunk of createReadStream(join(directory, filename))) {
      hash.update(chunk)
    }
  }
  return `${ORCAD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}

/** The installed files the artifact identity covers, in the build's order. */
async function listOrcadRequiredArtifactFilenames(directory: string): Promise<string[]> {
  return orcadArtifactFilenames(
    await readOrcadSlotTarget(directory),
    orcadMobileWebAssetFilenames(await readFile(join(directory, ORCAD_MOBILE_WEB_MANIFEST), 'utf8'))
  )
}

/** The required files plus the optional browser driver when it was delivered. */
export async function listOrcadArtifactFilenames(directory: string): Promise<string[]> {
  const target = await readOrcadSlotTarget(directory)
  const platform = target.startsWith('win32-')
    ? 'win32'
    : target.startsWith('darwin-')
      ? 'darwin'
      : 'linux'
  const browser = orcadAgentBrowserNativeName(
    platform,
    target.split('-')[1] ?? '',
    target.endsWith('-musl') ? 'musl' : 'glibc'
  )
  const filenames = await listOrcadRequiredArtifactFilenames(directory)
  if (existsSync(join(directory, browser))) {
    filenames.push(browser)
  }
  return filenames
}

async function readOrcadSlotTarget(directory: string) {
  return z
    .enum([...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS])
    .parse((await readFile(join(directory, ORCAD_SERVER_TARGET_FILENAME), 'utf8')).trim())
}
