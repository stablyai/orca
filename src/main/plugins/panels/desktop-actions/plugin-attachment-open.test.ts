import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readAttachmentTextChunk } from '../../../native-chat/agent-session-attachments/agent-session-attachment-text-read'
import { openPluginAttachment, type PluginAttachmentOpenDeps } from './plugin-attachment-open'
import { pairedServerAttachmentReader } from './plugin-attachment-remote-read'

const UPLOAD = '0b7c4a52-6f1e-4c1d-9a3b-2e5f8d7c6b1a'
const PDF = Buffer.from('%PDF-1.7\n'.repeat(40_000))

let base: string
let stores: { local: string; server: string }
let opened: string[]
let reads: string[]
let revoked: boolean
let marks: boolean
let asked: { fileName: string; hostName: string | null }[]
let answer: 'allowed' | 'cancelled' | 'unavailable'

function deps(pluginId = 'acme.files'): PluginAttachmentOpenDeps {
  return {
    pluginId,
    copiesDir: join(base, 'userData', 'plugin-attachment-open'),
    // Each host reads its own store, as the desktop's and the server's stores do.
    readerFor: async (host) => {
      const root = host.kind === 'local' ? stores.local : stores.server
      return {
        read: (request) => {
          reads.push(request.path)
          return readAttachmentTextChunk(root, request)
        },
        hostName: host.kind === 'local' ? null : 'build-box'
      }
    },
    confirm: async (file) => {
      asked.push(file)
      return answer
    },
    assertActive: () => {
      if (revoked) {
        throw new Error('plugin is no longer approved')
      }
    },
    open: async (path) => {
      opened.push(path)
      return ''
    },
    markDownloaded: async () => marks
  }
}

function expectBytes(actual: Buffer, expected: Buffer): void {
  expect(actual.length).toBe(expected.length)
  expect(actual.equals(expected)).toBe(true)
}

async function stored(root: string, name: string, bytes: Buffer = PDF): Promise<string> {
  await mkdir(join(root, UPLOAD), { recursive: true })
  const path = join(root, UPLOAD, name)
  await writeFile(path, bytes)
  return path
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'plugin-attachment-open-'))
  stores = {
    local: join(base, 'desktop', 'agent-session-attachments'),
    server: join(base, 'server', 'agent-session-attachments')
  }
  opened = []
  reads = []
  revoked = false
  marks = true
  asked = []
  answer = 'allowed'
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('attachment.open', () => {
  it('opens a private copy of a local store file', async () => {
    const path = await stored(stores.local, 'report.pdf')
    await expect(openPluginAttachment({ hostId: 'local', path }, deps())).resolves.toEqual({
      opened: true
    })
    expect(opened).toHaveLength(1)
    expectBytes(await readFile(opened[0]!), PDF)
    expect(opened[0]!.startsWith(join(base, 'userData', 'plugin-attachment-open'))).toBe(true)
    if (process.platform !== 'win32') {
      expect((await stat(opened[0]!)).mode & 0o777).toBe(0o600)
      expect((await stat(join(opened[0]!, '..'))).mode & 0o777).toBe(0o700)
    }
  })

  it('asks the person, naming the file and its computer, and reads nothing unless allowed', async () => {
    const path = await stored(stores.server, 'scan.png')
    answer = 'cancelled'
    await expect(openPluginAttachment({ hostId: 'runtime:box', path }, deps())).resolves.toEqual({
      opened: false,
      reason: 'cancelled'
    })
    answer = 'unavailable'
    await expect(openPluginAttachment({ hostId: 'runtime:box', path }, deps())).resolves.toEqual({
      opened: false,
      reason: 'consent-unavailable'
    })
    expect(asked).toEqual([
      { fileName: 'scan.png', hostName: 'build-box' },
      { fileName: 'scan.png', hostName: 'build-box' }
    ])
    expect(reads).toEqual([])
    expect(opened).toEqual([])
  })

  it('leaves only the finished copy, and none for a plugin that lost its approval', async () => {
    const path = await stored(stores.local, 'report.pdf')
    await openPluginAttachment({ hostId: 'local', path }, deps())
    const dir = join(opened[0]!, '..')
    expect(await readdir(dir)).toEqual(['report.pdf'])
    await rm(dir, { recursive: true })
    revoked = true
    await expect(openPluginAttachment({ hostId: 'local', path }, deps())).rejects.toThrow(
      'plugin is no longer approved'
    )
    expect(opened).toHaveLength(1)
    expect(await readdir(dir).catch(() => [])).toEqual([])
  })

  it('opens nothing and keeps no copy when the copy cannot be marked as downloaded', async () => {
    const path = await stored(stores.local, 'report.pdf')
    await openPluginAttachment({ hostId: 'local', path }, deps())
    const dir = join(opened[0]!, '..')
    await rm(opened[0]!)
    marks = false
    await expect(openPluginAttachment({ hostId: 'local', path }, deps())).rejects.toThrow(
      'could not be marked as downloaded'
    )
    expect(opened).toHaveLength(1)
    expect(await readdir(dir)).toEqual([])
  })

  it('stops reading once the plugin loses its approval mid-read', async () => {
    const path = await stored(stores.server, 'scan.png', Buffer.alloc(5 * 1024 * 1024, 7))
    const base = deps()
    const revokeAfterProbe: PluginAttachmentOpenDeps = {
      ...base,
      readerFor: async (host) => {
        const { read, hostName } = await base.readerFor(host)
        return {
          hostName,
          read: (request) => {
            revoked = true
            return read(request)
          }
        }
      }
    }
    await expect(
      openPluginAttachment({ hostId: 'runtime:box', path }, revokeAfterProbe)
    ).rejects.toThrow('plugin is no longer approved')
    expect(reads).toHaveLength(1)
    expect(opened).toEqual([])
  })

  it("never removes another plugin's copy when one plugin is refused", async () => {
    const path = await stored(stores.local, 'report.pdf')
    await openPluginAttachment({ hostId: 'local', path }, deps('acme.files'))
    revoked = true
    await expect(
      openPluginAttachment({ hostId: 'local', path }, deps('other.plugin'))
    ).rejects.toThrow('plugin is no longer approved')
    expectBytes(await readFile(opened[0]!), PDF)
  })

  it("reads a paired server's file through that server's store, in ranges", async () => {
    const bytes = Buffer.alloc(5 * 1024 * 1024, 7)
    const path = await stored(stores.server, 'scan.png', bytes)
    await expect(
      openPluginAttachment({ hostId: 'runtime:nq-spark-2', path }, deps())
    ).resolves.toEqual({ opened: true })
    expect(reads.length).toBeGreaterThan(2)
    expectBytes(await readFile(opened[0]!), bytes)
  })

  it('keeps one copy per host, so the same upload on two hosts never shares a file', async () => {
    const local = await stored(stores.local, 'a.pdf')
    const remote = await stored(stores.server, 'a.pdf', Buffer.from('%PDF-other'))
    await openPluginAttachment({ hostId: 'local', path: local }, deps())
    await openPluginAttachment({ hostId: 'runtime:server', path: remote }, deps())
    expect(opened[0]).not.toBe(opened[1])
    expectBytes(await readFile(opened[0]!), PDF)
  })

  it.each([
    ['a path outside any store', () => join(base, 'notes.pdf')],
    ['a relative path', () => `agent-session-attachments/${UPLOAD}/a.pdf`],
    ['a path with ..', () => `${stores.local}/${UPLOAD}/../${UPLOAD}/a.pdf`],
    ['a folder that is no upload id', () => join(stores.local, 'not-an-upload', 'a.pdf')],
    ['an upload still being written', () => join(stores.local, UPLOAD, '.upload.part')]
  ])('refuses %s before reading anything', async (_label, path) => {
    await expect(openPluginAttachment({ hostId: 'local', path: path() }, deps())).rejects.toThrow(
      'path is not a file in a chat attachment store'
    )
    expect(reads).toEqual([])
  })

  it("refuses a path shaped like a store that is not this host's store", async () => {
    const elsewhere = join(base, 'other', 'agent-session-attachments')
    const path = await stored(elsewhere, 'a.pdf')
    await expect(openPluginAttachment({ hostId: 'local', path }, deps())).rejects.toThrow(
      'Not a committed chat attachment'
    )
    expect(opened).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('refuses a symlink out of the store', async () => {
    const outside = join(base, 'secret.pdf')
    await writeFile(outside, PDF)
    await mkdir(join(stores.local, UPLOAD), { recursive: true })
    const path = join(stores.local, UPLOAD, 'link.pdf')
    await symlink(outside, path)
    await expect(openPluginAttachment({ hostId: 'local', path }, deps())).rejects.toThrow()
    expect(opened).toEqual([])
  })

  it.each(['run.command', 'tool.app', 'setup.exe', 'x.sh', 'a.webloc', 'b.desktop', 'c.lnk', 'd'])(
    'refuses %s, which a computer may run',
    async (name) => {
      const path = await stored(stores.local, name)
      await expect(openPluginAttachment({ hostId: 'local', path }, deps())).rejects.toThrow(
        /plugins cannot open/
      )
      expect(reads).toEqual([])
    }
  )

  it('refuses a file over 50 MB', async () => {
    const path = await stored(stores.server, 'big.pdf', Buffer.alloc(0))
    await truncate(path, 50 * 1024 * 1024 + 1)
    await expect(openPluginAttachment({ hostId: 'runtime:server', path }, deps())).rejects.toThrow()
    expect(opened).toEqual([])
  })

  it.each(['ssh:box', 'runtime:', 'elsewhere'])('refuses host %s', async (hostId) => {
    const path = await stored(stores.local, 'a.pdf')
    await expect(openPluginAttachment({ hostId, path }, deps())).rejects.toThrow(
      'hostId must be local or runtime:<environment>'
    )
  })

  it('refuses a server this desktop is not paired with', async () => {
    await expect(pairedServerAttachmentReader(join(base, 'userData'), 'nowhere')).rejects.toThrow()
  })
})
