import { openAuthorizedDocPreviewTarget } from '#shared/document-preview/doc-preview-file-access'
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ownPath } from '../sharing/bot-share-own-path'
import { portableFile, portableText, type MigrationBundle } from './migration-bundle'

export async function migrationFiles(root: string): Promise<MigrationBundle['files']> {
  const home = { path: root, real: await realpath(root) }
  if (!(await lstat(root)).isDirectory()) {
    throw new Error('Invalid bot home.')
  }
  const files: MigrationBundle['files'] = []
  let remaining = 8 * 1024 * 1024
  async function visit(path: string): Promise<void> {
    if (!portableFile(path) && path !== 'skills' && path !== 'memory') {
      return
    }
    const parts = path.split('/')
    const resolved = await ownPath(home, ...parts)
    if (resolved === null) {
      return
    }
    if (resolved === 'linked') {
      throw new Error('Linked files cannot be moved.')
    }
    const stat = await lstat(resolved.own)
    if (stat.isDirectory()) {
      if (path.endsWith('.md')) {
        throw new Error('Expected a bot file.')
      }
      for (const name of (await readdir(resolved.own)).sort()) {
        await visit(`${path}/${name}`)
      }
      return
    }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining || files.length >= 2048) {
      throw new Error('Unsafe or oversized bot file.')
    }
    const { handle, canonicalTarget } = await openAuthorizedDocPreviewTarget({
      boundaryPath: home.real,
      entryPath: resolved.own,
      targetPath: resolved.own,
      implicitRootPath: null,
      authorizedRootPaths: []
    })
    try {
      const opened = await handle.stat()
      if (
        canonicalTarget !== resolved.own ||
        opened.ino !== stat.ino ||
        opened.dev !== stat.dev ||
        opened.nlink !== 1 ||
        (await realpath(resolved.own)) !== resolved.own
      ) {
        throw new Error('Bot file replaced.')
      }
      const buffer = Buffer.alloc(stat.size + 1)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) {
          break
        }
        offset += bytesRead
      }
      if (offset !== stat.size || (await handle.stat()).ctimeMs !== stat.ctimeMs) {
        throw new Error('Bot file changed.')
      }
      remaining -= offset
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset))
      files.push({ path, text: portableText(text) })
    } finally {
      await handle.close()
    }
  }
  for (const path of ['SOUL.md', 'MEMORY.md', 'memory', 'skills']) {
    await visit(path)
  }
  return files
}

export async function stageFiles(parent: string, files: MigrationBundle['files']): Promise<string> {
  const root = await mkdtemp(join(parent, '.move-'))
  try {
    for (const file of files) {
      if (!portableFile(file.path)) {
        throw new Error('Invalid migration file.')
      }
      const destination = join(root, ...file.path.split('/'))
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      await writeFile(destination, file.text, { flag: 'wx', mode: 0o600, flush: true })
    }
    return root
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
