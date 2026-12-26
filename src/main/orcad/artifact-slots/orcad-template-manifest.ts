import { z } from 'zod'
import { isSafeOrcadPackagedCommonPath } from '../../../shared/remote-runtime/orcad-distribution/orcad-packaged-common-path'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const Sha256Schema = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/u))
const TemplateTargetSchema = lazyZodSchema(() =>
  z
    .object({
      files: z.record(z.string(), Sha256Schema),
      packagedRipgrep: z.literal(true).optional(),
      browserName: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)
        .optional(),
      browserSha256: Sha256Schema.optional(),
      /** The driver is the app's own `resources/<browserName>`, not a template copy. */
      packagedBrowser: z.literal(true).optional()
    })
    .refine((target) => Boolean(target.browserName) === Boolean(target.browserSha256), {
      message: 'browserName and browserSha256 must either both be present or both be absent'
    })
    .refine((target) => !target.packagedBrowser || Boolean(target.browserName), {
      message: 'packagedBrowser requires browserName'
    })
)
export const OrcadTemplateManifestSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.union([z.literal(3), z.literal(4), z.literal(5), z.literal(6)]),
      runtime: z.enum(['node', 'standalone-bun']).optional(),
      /** Standalone builds only: a host that failed on this Bun is offered another one, never this one. */
      bunVersion: z
        .string()
        .regex(/^\d+\.\d+\.\d+[A-Za-z0-9.+-]*$/u)
        .optional(),
      commonSha256: z.record(z.string(), Sha256Schema),
      /** Common files deduplicated to Resources/-relative paths in packaged desktop builds. */
      packagedCommonPaths: z
        .record(
          z.string(),
          z.string().refine(isSafeOrcadPackagedCommonPath, 'invalid packagedCommonPaths entry')
        )
        .optional(),
      targets: z.record(z.string(), TemplateTargetSchema),
      /** Schema 6 alias targets (e.g. `linux-x64-glibc217` -> `linux-x64-glibc`) sharing verified bytes without duplicating ~95 MB binaries. */
      targetAliases: z.record(z.string(), z.string()).optional()
    })
    .refine(
      (manifest) =>
        manifest.packagedCommonPaths === undefined ||
        manifest.schemaVersion === 5 ||
        manifest.schemaVersion === 6,
      { message: 'packagedCommonPaths requires schemaVersion 5 or 6' }
    )
    .refine(
      (manifest) => (manifest.runtime === 'standalone-bun') === (manifest.schemaVersion === 6),
      {
        message:
          'schemaVersion 6 and runtime "standalone-bun" must either both be set or both be absent'
      }
    )
    .refine((manifest) => manifest.targetAliases === undefined || manifest.schemaVersion === 6, {
      message: 'targetAliases requires schemaVersion 6'
    })
    .refine(
      (manifest) =>
        manifest.targetAliases === undefined ||
        Object.entries(manifest.targetAliases).every(
          ([alias, canonical]) =>
            !Object.hasOwn(manifest.targets, alias) && Object.hasOwn(manifest.targets, canonical)
        ),
      { message: 'targetAliases must point to existing targets without colliding' }
    )
    .refine(
      (manifest) =>
        manifest.packagedCommonPaths === undefined ||
        Object.keys(manifest.packagedCommonPaths).every((filename) =>
          Object.hasOwn(manifest.commonSha256, filename)
        ),
      { message: 'packagedCommonPaths keys must exist in commonSha256' }
    )
)

export type OrcadTemplateManifest = z.infer<typeof OrcadTemplateManifestSchema>

export function isStandaloneBunTemplateManifest(manifest: OrcadTemplateManifest): boolean {
  return manifest.schemaVersion === 6 && manifest.runtime === 'standalone-bun'
}

export function resolveManifestTarget(manifest: OrcadTemplateManifest, target: string): string {
  const aliases = manifest.targetAliases
  if (aliases && Object.hasOwn(aliases, target)) {
    return aliases[target]
  }
  return target
}
