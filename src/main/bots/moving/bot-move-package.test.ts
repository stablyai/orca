import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BotMovePackageError,
  botMovePackageRoleOf,
  newBotMovePackageKey,
  parseBotMovePackageManifest,
  writeBotMovePackage
} from './bot-move-package'
import { readBotMovePackage } from './bot-move-package-read'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bot-move-package-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

async function pack() {
  const transcript = join(folder, 'source.jsonl')
  await writeFile(transcript, '{"cwd":"/a"}\n'.repeat(5000))
  return await writeBotMovePackage({
    outputPath: join(folder, 'outbox', 'reviewer.orcamove'),
    moveId: 'move-1',
    botName: 'reviewer',
    rowSchemas: { items: 3 },
    entries: [
      { path: 'record/bot.json', bytes: Buffer.from('{"name":"reviewer"}') },
      { path: 'home/SOUL.md', bytes: Buffer.from('# Soul\n') },
      { path: 'home/memory/a.md', bytes: Buffer.alloc(0) },
      { path: 'chat/s1/transcript.jsonl', sourcePath: transcript }
    ]
  })
}

async function expectRefused(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught)
  expect(error instanceof BotMovePackageError ? error.code : error).toBe(code)
}

describe('bot move package', () => {
  it('round-trips every file, sealed so the plain text never shows', async () => {
    const written = await pack()
    const sealed = await readFile(join(folder, 'outbox', 'reviewer.orcamove'))
    expect(sealed.includes(Buffer.from('reviewer'))).toBe(false)
    expect(sealed.length).toBe(written.bytes)
    const out = join(folder, 'in')
    const manifest = await readBotMovePackage({
      packagePath: join(folder, 'outbox', 'reviewer.orcamove'),
      sha256: written.sha256,
      key: written.key,
      destinationDirectory: out,
      rowSchemas: { items: 3 }
    })
    expect(manifest.files.map((file) => file.path)).toEqual([
      'record/bot.json',
      'home/SOUL.md',
      'home/memory/a.md',
      'chat/s1/transcript.jsonl'
    ])
    expect(await readFile(join(out, 'home', 'SOUL.md'), 'utf8')).toBe('# Soul\n')
    expect((await stat(join(out, 'home', 'memory', 'a.md'))).size).toBe(0)
    expect(await readFile(join(out, 'chat', 's1', 'transcript.jsonl'), 'utf8')).toBe(
      '{"cwd":"/a"}\n'.repeat(5000)
    )
  })

  it('refuses a changed byte, a wrong key and another build, leaving nothing behind', async () => {
    const written = await pack()
    const path = join(folder, 'outbox', 'reviewer.orcamove')
    const read = (overrides: { sha256?: string; key?: string; rows?: Record<string, number> }) =>
      readBotMovePackage({
        packagePath: path,
        sha256: overrides.sha256 ?? written.sha256,
        key: overrides.key ?? written.key,
        destinationDirectory: join(folder, 'in'),
        rowSchemas: overrides.rows ?? { items: 3 }
      })
    await expectRefused(read({ key: newBotMovePackageKey() }), 'bot-move-package-unreadable')
    await expectRefused(read({ rows: { items: 4 } }), 'bot-move-package-schema-mismatch')

    // One byte of the GCM tag (the file's last 16): the ciphertext, gzip and per-file hashes stay intact.
    const { size } = await stat(path)
    const handle = await open(path, 'r+')
    const byte = Buffer.alloc(1)
    await handle.read(byte, 0, 1, size - 1)
    await handle.write(Buffer.from([byte[0] ^ 1]), 0, 1, size - 1)
    await handle.close()
    await expectRefused(read({}), 'bot-move-package-digest-mismatch')
    // A tamperer who also forged the record's hash still fails the cipher's tag.
    const { createHash } = await import('node:crypto')
    const forged = createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
    await expectRefused(read({ sha256: forged }), 'bot-move-package-unreadable')
    expect(await readdir(folder)).not.toContain('in')
  })

  it('never follows a link, and says when the package is gone or the destination is taken', async () => {
    await writeFile(join(folder, 'secret'), 'outside the home')
    await symlink(join(folder, 'secret'), join(folder, 'link'))
    await expectRefused(
      writeBotMovePackage({
        outputPath: join(folder, 'outbox', 'reviewer.orcamove'),
        moveId: 'move-1',
        botName: 'reviewer',
        rowSchemas: {},
        entries: [{ path: 'home/link.md', sourcePath: join(folder, 'link') }]
      }),
      'bot-move-package-path'
    )

    const written = await pack()
    const read = (packagePath: string) =>
      readBotMovePackage({
        packagePath,
        sha256: written.sha256,
        key: written.key,
        destinationDirectory: join(folder, 'in'),
        rowSchemas: { items: 3 }
      })
    await expectRefused(read(join(folder, 'gone.orcamove')), 'bot-move-package-missing')
    await mkdir(join(folder, 'in'))
    await expectRefused(
      read(join(folder, 'outbox', 'reviewer.orcamove')),
      'bot-move-package-destination-exists'
    )
  })

  it('refuses in-memory entries past the size limit before copying them', async () => {
    // 2049 paths sharing one 1 MiB buffer: just over 2 GiB if each were copied. The bad path last
    // would fail first if the entries were copied and described before the limit check.
    const shared = Buffer.alloc(1024 * 1024)
    const entries = Array.from({ length: 2049 }, (_, index) => ({
      path: `home/f${index}`,
      bytes: shared
    }))
    entries.push({ path: '../escape', bytes: shared })
    const write = writeBotMovePackage({
      outputPath: join(folder, 'outbox', 'big.orcamove'),
      moveId: 'move-1',
      botName: 'reviewer',
      rowSchemas: {},
      entries
    })
    await expectRefused(write, 'bot-move-package-size-limit')
    expect(await readdir(folder)).not.toContain('outbox')
  })

  it('takes only plain relative paths under a known role', () => {
    expect(botMovePackageRoleOf('home/memory/a.md')).toBe('home')
    expect(botMovePackageRoleOf('rows/items.jsonl')).toBe('rows')
    for (const path of [
      'home/../x',
      '/home/a',
      'home\\a',
      'home//a',
      'secrets/a',
      'home',
      'C:/home/a',
      'home/C:/Windows/x',
      // Names Windows can't create.
      'home/notes?.md',
      'home/CON',
      'home/aux.txt',
      'home/a.',
      'home/a '
    ]) {
      expect(botMovePackageRoleOf(path)).toBeNull()
    }
    expect(botMovePackageRoleOf('home/console.md')).toBe('home')
  })

  it('refuses a manifest no supported volume can unpack', () => {
    const file = (path: string, role = path.split('/')[0]) => ({
      path,
      role,
      size: 0,
      sha256: '0'.repeat(64)
    })
    const manifest = (
      files: ReturnType<typeof file>[],
      rowSchemas: Record<string, number> = {}
    ) => ({
      schemaVersion: 1,
      kind: 'bot-move',
      moveId: 'move-1',
      botName: 'reviewer',
      createdAt: new Date(0).toISOString(),
      rowSchemas,
      files
    })
    const code = (value: unknown) => {
      try {
        parseBotMovePackageManifest(value)
        return null
      } catch (error) {
        return error instanceof BotMovePackageError ? error.code : error
      }
    }
    expect(code(manifest([file('home/a/b'), file('home/a/c')]))).toBeNull()
    expect(code(manifest([file('home/a'), file('home/a/b')]))).toBe('bot-move-package-path')
    expect(code(manifest([file('home/A/b'), file('home/a')]))).toBe('bot-move-package-path')
    // The same name composed and decomposed: one file on a normalizing volume.
    expect(code(manifest([file('home/caf\u00e9.md'), file('home/cafe\u0301.md')]))).toBe(
      'bot-move-package-path'
    )
    expect(code(manifest([file('rows/items.json')]))).toBe('bot-move-package-schema-mismatch')
    expect(code(manifest([file('rows/items.json')], { items: 3 }))).toBeNull()
    // Only the manifest's own entries count, not names Object.prototype carries; version 0 is valid.
    expect(code(manifest([file('rows/constructor.jsonl')]))).toBe(
      'bot-move-package-schema-mismatch'
    )
    expect(code(manifest([file('rows/items.json')], { items: 0 }))).toBeNull()
    expect(code(manifest([file('rows/settings.v2.jsonl')], { 'settings.v2': 1 }))).toBeNull()
  })
})
