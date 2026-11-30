import { z } from 'zod'
import { isSafeOrcadPackagedCommonPath } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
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
      schemaVersion: z.union([z.literal(3), z.literal(4), z.literal(5)]),
      commonSha256: z.record(z.string(), Sha256Schema),
      /** Common files deduplicated to Resources/-relative paths in packaged desktop builds. */
      packagedCommonPaths: z
        .record(
          z.string(),
          z.string().refine(isSafeOrcadPackagedCommonPath, 'invalid packagedCommonPaths entry')
        )
        .optional(),
      targets: z.record(z.string(), TemplateTargetSchema)
    })
    .refine(
      (manifest) => manifest.packagedCommonPaths === undefined || manifest.schemaVersion === 5,
      { message: 'packagedCommonPaths requires schemaVersion 5' }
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
