import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const ContainerHostRecordSchema = lazyZodSchema(() =>
  z.object({
    environmentId: z.string(),
    containerName: z.string(),
    port: z.number().int(),
    /** Checked once, before the first start. An agent can replace a folder by a link later. */
    projectFolders: z.array(z.string()),
    worktreeFolder: z.string(),
    gitConfig: z.array(z.tuple([z.string(), z.string()])),
    /** The image and the server version of the container. */
    build: z.string(),
    /** The repo or folder on the server. Absent for a container of a whole project, from older versions. */
    checkout: z.object({ repoId: z.string(), path: z.string() }).optional()
  })
)
const ContainerHostFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    hosts: z.array(ContainerHostRecordSchema)
  })
)

export type ContainerHostRecord = z.infer<typeof ContainerHostRecordSchema>

// Not in the server list: older Orca versions must still read that file.
function recordsPath(userDataPath: string): string {
  return join(userDataPath, 'orca-container-hosts.json')
}

export async function readContainerHosts(userDataPath: string): Promise<ContainerHostRecord[]> {
  const text = await readFile(recordsPath(userDataPath), 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  return text === null ? [] : ContainerHostFileSchema.parse(JSON.parse(text)).hosts
}

let lastChange: Promise<void> = Promise.resolve()

/** One change at a time: two containers can start at once, and each change writes the whole file. */
function changeContainerHosts(
  userDataPath: string,
  change: (hosts: ContainerHostRecord[]) => ContainerHostRecord[]
): Promise<void> {
  const next = lastChange.then(async () => {
    const hosts = change(await readContainerHosts(userDataPath))
    const path = recordsPath(userDataPath)
    await writeFile(`${path}.tmp`, JSON.stringify({ version: 1, hosts }, null, 2), { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  })
  lastChange = next.catch(() => undefined)
  return next
}

/** Adds the record, or replaces the one of the same server. */
export function saveContainerHost(
  userDataPath: string,
  record: ContainerHostRecord
): Promise<void> {
  return changeContainerHosts(userDataPath, (hosts) => [
    ...hosts.filter((host) => host.environmentId !== record.environmentId),
    record
  ])
}

export function deleteContainerHost(userDataPath: string, environmentId: string): Promise<void> {
  return changeContainerHosts(userDataPath, (hosts) =>
    hosts.filter((host) => host.environmentId !== environmentId)
  )
}
