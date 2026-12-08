import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, relative, sep } from 'node:path'
import { vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

/** Keep real fixture files while hiding machine and ancestor settings outside the fixture. */
export async function isolateAccessSettings(root: string): Promise<void> {
  const fs = await vi.importActual<typeof FsPromises>('node:fs/promises')
  const roots = [root, await fs.realpath(root)]
  vi.mocked(readFile).mockImplementation((file, options) => {
    if (
      typeof file === 'string' &&
      ['settings.json', 'settings.local.json', 'managed-settings.json'].includes(basename(file)) &&
      !roots.some((base) => {
        const tail = relative(base, file)
        return tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail)
      })
    ) {
      return Promise.reject(Object.assign(new Error('outside test settings'), { code: 'ENOENT' }))
    }
    return fs.readFile(file, options)
  })
}
