import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatPaxRecord } from '../../archive/pax-record'
import { USTAR_BLOCK_BYTES } from '../../archive/ustar-entry-header'
import type { RemoteInstallTransport } from '../../managed-server/install/remote-install-transport'
import { WSL_UPLOAD_PROMOTED, uploadDirectoryIntoWsl } from './wsl-directory-upload'

const capturedTarStreams: Buffer[] = []

vi.mock('../../ssh/remote-exec/remote-exec-command', () => ({
  execCommand: vi.fn(async (_conn: unknown, command: string, options?: { stdin?: Readable }) => {
    if (command.includes('tar -x -o -f - -C')) {
      const chunks: Buffer[] = []
      if (options?.stdin) {
        for await (const chunk of options.stdin) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
      }
      capturedTarStreams.push(Buffer.concat(chunks))
      return ''
    }
    return WSL_UPLOAD_PROMOTED
  })
}))

const transport: RemoteInstallTransport = {
  exec: async () => {
    throw new Error('unexpected exec')
  },
  usesSystemSshTransport: () => false,
  getConnectGeneration: () => 0,
  writeFile: async () => {},
  uploadDirectory: async () => {}
}

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-wsl-upload-tar-'))
  capturedTarStreams.length = 0
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('uploadDirectoryIntoWsl tar path encoding', () => {
  it('emits PAX path headers for directories and files exceeding 100 UTF-8 bytes', async () => {
    const longDir = `dir-${'a'.repeat(105)}`
    const cjkFile = `${'日本語'.repeat(12)}.txt`
    const fileRelativePath = `${longDir}/${cjkFile}`
    mkdirSync(join(root, longDir), { recursive: true })
    writeFileSync(join(root, longDir, cjkFile), 'hello')

    await uploadDirectoryIntoWsl(transport, root, null, '/home/user/dest')

    expect(capturedTarStreams).toHaveLength(1)
    const archive = capturedTarStreams[0]!
    expect(archive.length).toBeGreaterThanOrEqual(USTAR_BLOCK_BYTES * 4)

    // First entry is the long directory, encoded with a type-'x' PAX header.
    expect(String.fromCharCode(archive[156]!)).toBe('x')
    expect(archive.toString('utf8')).toContain(formatPaxRecord('path', `./${longDir}`))
    expect(archive.toString('utf8')).toContain(formatPaxRecord('path', `./${fileRelativePath}`))
  })
})
