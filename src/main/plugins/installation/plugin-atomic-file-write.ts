import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'

export type PluginAtomicWriteOptions = {
  mode?: number
  afterWrite?: () => Promise<void>
  beforeRename?: () => void
}

export async function writePluginFileAtomically(
  target: string,
  contents: string,
  options?: PluginAtomicWriteOptions
): Promise<void> {
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { encoding: 'utf8', mode: options?.mode })
    if (options?.afterWrite) {
      await options.afterWrite()
    }
    await renameWithWindowsRetry(temporary, target, options?.beforeRename)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}
