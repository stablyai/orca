import { mkdtemp, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'

const SIZE_CHECK_INTERVAL_MS = 1_000

export type ListingStdoutFile = {
  redirect(launch: ProviderProcessLaunch): ProviderProcessLaunch
  /** Nothing else stops a runaway CLI, since a file never pushes back. */
  watchOverflow(onOverflow: () => void): () => void
  /** Null once the output passes the limit. */
  read(): Promise<string | null>
  remove(): Promise<void>
}

/** A private file for a listing's stdout; null (keep the pipe) on Windows or without usable temp space. */
export async function createListingStdoutFile(
  maxOutputBytes: number,
  platform: NodeJS.Platform = process.platform
): Promise<ListingStdoutFile | null> {
  if (platform === 'win32') {
    return null
  }
  const root = tmpdir()
  let folder: string | undefined
  const remove = async (): Promise<void> => {
    if (folder) {
      await rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }
  try {
    const { bavail, bsize } = await statfs(root)
    if (bavail * bsize <= maxOutputBytes) {
      return null
    }
    folder = await mkdtemp(join(root, 'orca-model-listing-'))
    const path = join(folder, 'stdout')
    await writeFile(path, '', { mode: 0o600, flag: 'wx' })
    const overflowed = async (): Promise<boolean> => (await stat(path)).size > maxOutputBytes
    return {
      // `exec` keeps the CLI as the supervised process, with its own exit status and signals.
      redirect: (launch) => ({
        ...launch,
        command: '/bin/sh',
        args: ['-c', 'exec "$@" >"$0"', path, launch.command, ...launch.args]
      }),
      watchOverflow: (onOverflow) => {
        const timer = setInterval(() => {
          void overflowed().then(
            (over) => over && onOverflow(),
            () => {}
          )
        }, SIZE_CHECK_INTERVAL_MS)
        return () => clearInterval(timer)
      },
      read: async () => ((await overflowed()) ? null : readFile(path, 'utf8')),
      remove
    }
  } catch {
    await remove()
    return null
  }
}
