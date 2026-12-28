import { mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'

const SUFFIX = '.removing'

export type ChatAppRemoval = { account: string; pluginKey: string }

/** A note for each account whose removal has begun, so that a failed or interrupted one is finished. */
export class ChatAppRemovals {
  constructor(private readonly folder: string) {}

  async list(): Promise<ChatAppRemoval[]> {
    const names = await readdir(this.folder).catch((error: unknown) => {
      if (isFileMissing(error)) {
        return []
      }
      throw error
    })
    return Promise.all(
      names
        .filter((name) => name.endsWith(SUFFIX))
        .map(async (name) => ({
          account: name.slice(0, -SUFFIX.length),
          pluginKey: await readFile(join(this.folder, name), 'utf8')
        }))
    )
  }

  async begin({ account, pluginKey }: ChatAppRemoval): Promise<void> {
    await mkdir(this.folder, { recursive: true })
    await writePluginFileAtomically(this.path(account), pluginKey)
  }

  finish(account: string): Promise<void> {
    return rm(this.path(account), { force: true })
  }

  private path(account: string): string {
    return join(this.folder, `${account}${SUFFIX}`)
  }
}
