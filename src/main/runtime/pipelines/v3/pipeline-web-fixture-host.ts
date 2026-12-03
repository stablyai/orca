import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import * as z from 'zod'
import { decodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import {
  OperationDigest,
  OperationId
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { RegisteredOperation } from './pipeline-operation-contract'

const InstalledFile = lazyZodSchema(() =>
  z.strictObject({
    path: z
      .string()
      .max(4096)
      .refine((path) => isAbsolute(path) && !path.includes('\0')),
    sha256: OperationDigest
  })
)
const Grant = lazyZodSchema(() => z.enum(['fixture.report.write', 'fixture.report.cleanup']))
const HostConfig = lazyZodSchema(() =>
  z.strictObject({
    hostInstallationId: OperationId,
    installation: z.strictObject({
      node: InstalledFile.extend({ installationId: OperationId }),
      runner: InstalledFile,
      vite: InstalledFile,
      playwright: InstalledFile,
      chromium: InstalledFile
    }),
    projects: z.record(OperationId, z.array(Grant).max(2))
  })
)
export type PipelineWebFixtureInstallation = z.infer<typeof HostConfig>['installation']

export function webFixtureHostConfig(raw: string | undefined, hostId: string) {
  if (!raw || (process.platform !== 'darwin' && process.platform !== 'linux')) {
    return undefined
  }
  try {
    const config = HostConfig.parse(decodePipelineJson(raw))
    return config.hostInstallationId === hostId ? config : undefined
  } catch {
    return undefined
  }
}

export function webFixtureGranted(
  config: z.infer<typeof HostConfig>,
  projectId: string,
  manifest: RegisteredOperation['manifest']
) {
  const grants = Object.hasOwn(config.projects, projectId) ? config.projects[projectId] : []
  const { intent, cleanup } = manifest.body
  return (
    grants.includes(Grant.parse(intent.grant)) &&
    cleanup?.kind === 'separateOwnedEffect' &&
    grants.includes(Grant.parse(cleanup.grant))
  )
}

export async function webFixtureFilesAvailable(installation: PipelineWebFixtureInstallation) {
  try {
    const files = await Promise.all(
      Object.values(installation).map(async ({ path, sha256 }) => {
        if (!(await stat(path)).isFile()) {
          return false
        }
        const hash = createHash('sha256')
        for await (const bytes of createReadStream(path)) {
          hash.update(bytes)
        }
        return hash.digest('hex') === sha256
      })
    )
    await access(installation.node.path, constants.X_OK)
    await access(installation.chromium.path, constants.X_OK)
    return files.every(Boolean)
  } catch {
    return false
  }
}
