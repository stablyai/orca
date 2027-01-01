import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { RuntimeServerEnvironmentCommands } from './runtime-server-environment-commands'

// Windows drops trailing spaces from names, so the two folders cannot coexist there.
it.skipIf(process.platform === 'win32')(
  'lists the folder whose name ends in a space, not its trimmed sibling',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-browse-')))
    try {
      await mkdir(join(root, 'foo'))
      await mkdir(join(root, 'foo ', 'inside'), { recursive: true })
      const commands = new RuntimeServerEnvironmentCommands()

      expect(await commands.browseDirectory(join(root, 'foo '))).toMatchObject({
        resolvedPath: join(root, 'foo '),
        entries: [{ name: 'inside' }]
      })
      expect((await commands.browseDirectory(`${root} `)).resolvedPath).toBe(root)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
