import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLocalFilesystemProvider } from './local-provider'

it.skipIf(process.platform === 'win32')(
  'keeps uploaded scripts executable across chunks',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-upload-permissions-'))
    try {
      const provider = createLocalFilesystemProvider({
        requireStore: vi.fn(),
        resolveAuthorizedPath: async (path) => path
      })
      const script = join(root, 'build.sh')
      const plain = join(root, 'notes.txt')
      const readOnly = join(root, 'read-only.txt')

      await provider.writeFileBase64Chunk(script, 'YWJj', false, 0o755)
      await provider.writeFileBase64Chunk(script, 'ZGVm', true)
      await provider.writeFileBase64Chunk(plain, '', false)
      await provider.writeFileBase64Chunk(readOnly, '', false, 0o444)

      expect(await readFile(script, 'utf8')).toBe('abcdef')
      expect((await stat(script)).mode & 0o100).toBe(0o100)
      expect((await stat(plain)).mode & 0o111).toBe(0)
      expect((await stat(readOnly)).mode & 0o200).toBe(0o200)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
