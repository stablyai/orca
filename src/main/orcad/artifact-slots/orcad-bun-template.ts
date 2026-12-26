import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ORCAD_TEMPLATE_MANIFEST_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { OrcadTemplateManifestSchema, resolveManifestTarget } from './orcad-template-manifest'

/** A Bun build of this app's servers, offered beside the bundled Node one; no released app carries it yet. */
export async function readOrcadBunTemplate(
  target: NodeRuntimeTarget
): Promise<{ templateDir: string; bunVersion: string } | null> {
  const templateDir = process.env.ORCA_ORCAD_BUN_TEMPLATE_PATH
  if (!templateDir) {
    return null
  }
  const manifest = OrcadTemplateManifestSchema.parse(
    JSON.parse(await readFile(join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME), 'utf8'))
  )
  const { bunVersion } = manifest
  return bunVersion && Object.hasOwn(manifest.targets, resolveManifestTarget(manifest, target))
    ? { templateDir, bunVersion }
    : null
}
