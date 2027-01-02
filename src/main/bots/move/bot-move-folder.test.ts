import { createHash } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { staysOf } from './bot-home-for-new-owner'
import { HOME_FOR_NEW_OWNER } from './bot-new-owner'
import {
  changedSinceCopy,
  packBotFolder,
  unpackBotFolder,
  type PackedHome
} from './bot-move-folder'

let root: string
let home: string
let there: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-folder-'))
  home = join(root, 'scout')
  there = join(root, 'there')
  write('SOUL.md', 'I am Scout')
  write('MEMORY.md', '# Memory')
  write('bot.json', '{}')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function write(path: string, text: string | Buffer) {
  const at = join(home, path)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, text)
  return at
}
const ID = '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01'

const sumOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const packedAt = () => join(root, 'packed')
const pack = () => packBotFolder(home, packedAt(), { items: 'of Scout' })
const records = () => join(root, 'records')

async function move() {
  const { leftOut, packed: _, ...file } = await pack()
  const bytes = readFileSync(packedAt())
  expect(file).toEqual({
    byteLength: bytes.length,
    sha256: sumOf(bytes)
  })
  const notHere = await unpackBotFolder(packedAt(), { id: ID, ...file }, there, records())
  return { leftOut, notHere }
}

/** A package as another computer could have made it. */
async function unpack(index: Record<string, unknown>, bytes = '') {
  const text = Buffer.from(
    JSON.stringify({ folders: [], files: [], links: [], records: null, sums: {}, ...index })
  )
  const length = Buffer.alloc(4)
  length.writeUInt32LE(text.length)
  const all = Buffer.concat([Buffer.from(bytes), text, length])
  writeFileSync(packedAt(), all)
  const file = { id: ID, byteLength: all.length, sha256: sumOf(all) }
  return unpackBotFolder(packedAt(), file, there, records())
}
const fileOf = (path: string, size = 1) => ({ path, size, mtime: 0, mode: 0o644 })

// A bot's memory and files exist once it moved only as this wrote them.
describe("a bot's folder on its way to another computer", () => {
  it('arrives with every file, empty folder, date and program as it was', async () => {
    const large = Buffer.alloc(2_500_000, 7)
    write('memory/places.md', '- café ☕')
    write('files/large.bin', large)
    write('files/empty', '')
    mkdirSync(join(home, 'empty', 'inner'), { recursive: true })
    chmodSync(write('tools/run.sh', 'echo'), 0o755)
    chmodSync(write('key', 'k'), 0o600)
    // More than most computers give a new file by themselves.
    chmodSync(write('shared', 's'), 0o666)
    mkdirSync(join(home, 'own'), { mode: 0o700 })
    utimesSync(join(home, 'memory', 'places.md'), 1_700_000_000, 1_700_000_000)

    expect(await move()).toEqual({ leftOut: [], notHere: [] })
    expect(JSON.parse(readFileSync(records(), 'utf8'))).toEqual({ items: 'of Scout' })
    const all = (path: string) => readdirSync(path, { recursive: true }).map(String).sort()
    expect(all(there)).toEqual(all(home))
    expect(readFileSync(join(there, 'files', 'large.bin')).equals(large)).toBe(true)
    expect(readFileSync(join(there, 'memory', 'places.md'), 'utf8')).toBe('- café ☕')
    expect(lstatSync(join(there, 'memory', 'places.md')).mtimeMs).toBe(1_700_000_000_000)
    if (process.platform !== 'win32') {
      const modeOf = (path: string) => lstatSync(join(there, path)).mode & 0o777
      expect(['tools/run.sh', 'key', 'own', 'shared'].map(modeOf)).toEqual([
        0o755, 0o600, 0o700, 0o666
      ])
    }
  })

  // Windows lets only some people make links.
  describe.skipIf(process.platform === 'win32')('with links', () => {
    it('keeps the plain ones that stay in the folder, and names the others without reading them', async () => {
      const outside = join(root, 'outside')
      mkdirSync(outside)
      writeFileSync(join(outside, 'secret'), 'hidden words')
      write('notes/a.md', 'a')
      write('skills/notes/SKILL.md', '---\nname: notes\ndescription: Notes\n---\n')
      write('skills/notes.txt', 'no skill')
      const links: [string, string][] = [
        ['latest.md', 'notes/a.md'],
        ['gone', 'nowhere.md'],
        ['secret', join(outside, 'secret')],
        ['full', join(home, 'notes', 'a.md')],
        ['notes/up', '../SOUL.md'],
        // What it means depends on whether current is a link itself.
        ['unclear', 'current/../notes'],
        // Orca's own, made again there.
        ['.claude/skills', join(home, 'skills')],
        ['.claude/memory', join(home, 'memory')],
        ['.mine', join(home, 'skills')],
        ['.agents/skills/notes', join(home, 'skills', 'notes')],
        ['.agents/skills/mine', join(home, 'skills', 'notes')],
        ['.agents/skills/notes.txt', join(home, 'skills', 'notes.txt')]
      ]
      mkdirSync(join(home, '.claude'))
      mkdirSync(join(home, '.agents', 'skills'), { recursive: true })
      for (const [path, to] of links) {
        symlinkSync(to, join(home, path))
      }
      const { leftOut, notHere } = await move()
      const named = [
        '.agents/skills/mine',
        '.agents/skills/notes.txt',
        '.claude/memory',
        '.mine',
        'full',
        'notes/up',
        'secret',
        'unclear'
      ]
      expect([leftOut.sort(), notHere]).toEqual([named, []])
      expect(readdirSync(join(there, '.claude'))).toEqual([])
      expect(readFileSync(packedAt()).includes('hidden words')).toBe(false)
      expect(readFileSync(join(there, 'latest.md'), 'utf8')).toBe('a')
      expect(readlinkSync(join(there, 'gone'))).toBe('nowhere.md')
    })

    it.each(['SOUL.md', 'MEMORY.md', 'memory'])(
      'is refused when %s is a link to another place',
      async (path) => {
        mkdirSync(join(root, 'outside'))
        rmSync(join(home, path), { force: true })
        symlinkSync(join(root, 'outside'), join(home, path))
        await expect(pack()).rejects.toMatchObject({ reason: 'invalid', path })
      }
    )

    // It would arrive without its character, and nothing would say so.
    it('is refused when SOUL.md leads out of the home by another link', async () => {
      writeFileSync(join(root, 'outside'), 'its character')
      rmSync(join(home, 'SOUL.md'))
      mkdirSync(join(home, 'notes'))
      symlinkSync('notes/soul', join(home, 'SOUL.md'))
      symlinkSync(join(root, 'outside'), join(home, 'notes', 'soul'))
      await expect(pack()).rejects.toMatchObject({ reason: 'invalid', path: 'SOUL.md' })
    })

    it('brings SOUL.md along through links that stay in the home', async () => {
      renameSync(join(home, 'SOUL.md'), join(home, 'mine.md'))
      mkdirSync(join(home, 'notes'))
      symlinkSync('notes/soul', join(home, 'SOUL.md'))
      symlinkSync('mine.md', join(home, 'notes', 'mine.md'))
      writeFileSync(join(home, 'notes', 'real.md'), 'its character')
      symlinkSync('real.md', join(home, 'notes', 'soul'))
      await move()
      expect(readFileSync(join(there, 'SOUL.md'), 'utf8')).toBe('its character')
    })

    it.runIf(process.platform === 'darwin')(
      'brings SOUL.md along when its link spells the file otherwise',
      async () => {
        renameSync(join(home, 'SOUL.md'), join(home, 'Mine.md'))
        symlinkSync('mine.md', join(home, 'SOUL.md'))
        await move()
        expect(readFileSync(join(there, 'SOUL.md'), 'utf8')).toBe('I am Scout')
      }
    )

    // On a computer where Soul and soul are one file the second link can't be made, and SOUL.md leads to Soul.
    it('is refused there when SOUL.md would say something else', async () => {
      const files = ['notes/Soul', 'notes/real.md'].map((path) => fileOf(path))
      const index = {
        folders: [{ path: 'notes', mode: 0o755 }],
        files,
        links: [{ path: 'SOUL.md', to: 'notes/Soul' }],
        sums: { 'SOUL.md': sumOf(Buffer.from('b')) }
      }
      await expect(unpack(index, 'ab')).rejects.toMatchObject({
        reason: 'invalid',
        path: 'SOUL.md'
      })
      rmSync(there, { recursive: true })
      rmSync(records(), { force: true })
      await unpack({ ...index, sums: { 'SOUL.md': sumOf(Buffer.from('a')) } }, 'ab')
      expect(readFileSync(join(there, 'SOUL.md'), 'utf8')).toBe('a')
    })

    it('is refused when it is a link itself', async () => {
      const real = join(root, 'real')
      renameSync(home, real)
      symlinkSync(real, home)
      await expect(pack()).rejects.toMatchObject({ reason: 'invalid', path: '.' })
    })

    it('is refused when its memory is a link at all, as it could not go live', async () => {
      mkdirSync(join(home, 'notes'))
      symlinkSync('notes', join(home, 'memory'))
      await expect(pack()).rejects.toMatchObject({ reason: 'invalid', path: 'memory' })
    })

    it.each([
      ['a file under a link', { links: [{ path: 'a', to: '.' }], files: [fileOf('a/b')] }],
      ['a link under a link', { links: ['a', 'a/b'].map((path) => ({ path, to: '.' })) }],
      ['a file where a link is', { links: [{ path: 'a', to: 'b' }], files: [fileOf('a')] }]
    ])('writes nothing through a link when it is sent %s', async (_name, index) => {
      await unpack(index, 'x').catch(() => {})
      const found = existsSync(there) ? readdirSync(there) : []
      expect(found.filter((name) => name !== 'a')).toEqual([])
    })

    it.each(['../outside', '/outside', 'x/../../outside', 'x/../y'])(
      'makes no link to %s',
      async (to) => {
        await expect(unpack({ links: [{ path: 'a', to }] })).rejects.toThrow('damaged')
        expect(readdirSync(there)).toEqual([])
      }
    )
  })

  it.each(['../out', '/out', 'a/../../out', './out', 'a//b', ''])(
    'puts no file at %j',
    async (path) => {
      await expect(unpack({ files: [fileOf(path)] }, 'x')).rejects.toThrow('damaged')
      rmSync(there, { recursive: true })
      await expect(unpack({ folders: [{ path, mode: 0o755 }] })).rejects.toThrow('damaged')
      expect(existsSync(join(root, 'out'))).toBe(false)
    }
  )

  it('is refused when its bytes and its list do not match', async () => {
    await expect(unpack({ files: [fileOf('a', 2)] }, 'x')).rejects.toThrow('damaged')
    rmSync(there, { recursive: true, force: true })
    await expect(unpack({ files: [fileOf('a', 1)] }, 'xy')).rejects.toThrow('damaged')
    rmSync(there, { recursive: true, force: true })
    await expect(unpack({ files: [fileOf('gone/a', 1)] }, 'x')).rejects.toThrow('damaged')
  })

  it('names the second of two files or folders that are one here, and keeps the first', async () => {
    const folders = ['notes', 'notes'].map((path) => ({ path, mode: 0o755 }))
    const same = await unpack({ folders, files: [fileOf('a.md'), fileOf('a.md')] }, '12')
    expect([same, readFileSync(join(there, 'a.md'), 'utf8')]).toEqual([['notes', 'a.md'], '1'])
    if (process.platform !== 'win32') {
      expect(lstatSync(there).mode & 0o777).toBe(0o700)
    }
  })

  it('mixes no two folders whose names differ only in case', async () => {
    const folders = ['Notes', 'notes'].map((path) => ({ path, mode: 0o755 }))
    const same = await unpack({ folders, files: [fileOf('Notes/a'), fileOf('notes/b')] }, '12')
    // One folder on most Macs and on Windows, two on Linux.
    const isOne = existsSync(join(there, 'NOTES'))
    expect(same).toEqual(isOne ? ['notes'] : [])
    expect(readdirSync(join(there, 'Notes'))).toEqual(['a'])
  })

  it.each(['SOUL.md', 'MEMORY.md', 'bot.json'])(
    'can be tried again when %s is missing for a moment',
    async (path) => {
      const words = readFileSync(join(home, path))
      rmSync(join(home, path))
      const back = setTimeout(() => writeFileSync(join(home, path), words), 100)
      await expect(pack()).rejects.toMatchObject({ reason: 'changed', path })
      clearTimeout(back)
      rmSync(join(home, path))
      const backAgain = setTimeout(() => writeFileSync(join(home, path), words), 100)
      const packing = packBotFolder(home, packedAt(), {}, undefined, HOME_FOR_NEW_OWNER)
      await expect(packing).rejects.toMatchObject({ reason: 'changed', path })
      clearTimeout(backAgain)
    }
  )

  it('says so when a file without which it is another bot stays away', async () => {
    rmSync(join(home, 'SOUL.md'))
    await expect(pack()).rejects.toMatchObject({ reason: 'absent', path: 'SOUL.md' })
  })

  it.each([
    ['cut short', () => truncateSync(join(home, 'z.md'), 3)],
    ['written anew', () => writeFileSync(join(home, 'z.md'), 'not of it')],
    [
      'swapped',
      () => {
        writeFileSync(join(root, 'other'), 'not of it')
        renameSync(join(root, 'other'), join(home, 'z.md'))
      }
    ],
    [
      'made a folder',
      () => {
        rmSync(join(home, 'z.md'))
        mkdirSync(join(home, 'z.md'))
      }
    ]
  ])('can be tried again when a file is %s while it is packed', async (_name, change) => {
    write('z.md', 'all of it')
    const large = write('a.bin', Buffer.alloc(20_000_000))
    const packing = pack()
    // Listed by now, and not read yet.
    while (!existsSync(packedAt())) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    change()
    await expect(packing).rejects.toMatchObject({ reason: 'changed', path: 'z.md' })
    expect(lstatSync(large).size).toBe(20_000_000)
  })

  it('can be tried again when a file is written while it is read', async () => {
    const large = write('a.bin', Buffer.alloc(40_000_000))
    const packing = pack()
    while (!existsSync(packedAt()) || lstatSync(packedAt()).size < 1_000_000) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    const file = openSync(large, 'r+')
    writeSync(file, 'x', 39_999_999)
    closeSync(file)
    await expect(packing).rejects.toMatchObject({ reason: 'changed', path: 'a.bin' })
  })

  it('is refused before anything is sent when it is too large, with its largest folder', async () => {
    for (const [path, size] of [
      ['big/one', 90],
      ['big/two', 90],
      ['small', 30]
    ] as const) {
      truncateSync(write(path, ''), size * 1024 * 1024)
    }
    await expect(pack()).rejects.toMatchObject({ reason: 'size', path: 'big' })
    expect(existsSync(packedAt())).toBe(false)
  })
})

// Sent as unchanged when it isn't, a file the bot wrote in between is lost.
describe('a second copy of the folder', () => {
  const kept = (path: string) => readFileSync(join(there, path), 'utf8')

  /** The first copy is at `first`; the second packs what changed since and lands at `there`. */
  async function twice(change: () => void, sure = true) {
    const first = join(root, 'first')
    const { leftOut: _, packed, ...file } = await pack()
    await unpackBotFolder(packedAt(), { id: ID, ...file }, first, records())
    // As if the files had rested for a while when they were listed.
    const base: PackedHome = { ...packed, copy: 1, at: packed.at + (sure ? 60_000 : 0) }
    change()
    rmSync(packedAt())
    rmSync(records())
    const second = await packBotFolder(home, packedAt(), { items: 'newer' }, base)
    const again = { id: ID, byteLength: second.byteLength, sha256: second.sha256 }
    const land = (copy = 1, room?: Parameters<typeof unpackBotFolder>[5]) =>
      unpackBotFolder(packedAt(), again, there, records(), { copy, home: first }, room)
    return { first, land, sent: second.byteLength }
  }

  it('sends what changed, also where size and date are the same, and keeps the rest', async () => {
    const large = Buffer.alloc(2_500_000, 7)
    write('files/large.bin', large)
    chmodSync(write('files/run.sh', 'echo'), 0o755)
    write('memory/gone.md', 'forget me')
    const same = write('memory/same.md', 'tea ')
    utimesSync(same, 1_700_000_000, 1_700_000_000)
    utimesSync(join(home, 'files', 'large.bin'), 1_600_000_000, 1_600_000_000)
    const { land, sent } = await twice(() => {
      writeFileSync(same, 'milk')
      utimesSync(same, 1_700_000_000, 1_700_000_000)
      rmSync(join(home, 'memory', 'gone.md'))
      write('memory/new.md', 'new')
      renameSync(write('swap', '# Nemory'), join(home, 'MEMORY.md'))
    })
    expect(sent).toBeLessThan(5_000)
    const noRoom = async ([need]: { path: string; bytes: number }[]) => {
      expect(need!.bytes).toBeGreaterThan(large.length)
      throw new Error('disk')
    }
    await expect(land(1, noRoom)).rejects.toThrow('disk')
    expect(existsSync(there)).toBe(false)
    expect(await land()).toEqual([])
    expect(readFileSync(join(there, 'files', 'large.bin')).equals(large)).toBe(true)
    expect(lstatSync(join(there, 'files', 'large.bin')).mtimeMs).toBe(1_600_000_000_000)
    if (process.platform !== 'win32') {
      expect(lstatSync(join(there, 'files', 'run.sh')).mode & 0o777).toBe(0o755)
    }
    expect(['memory/same.md', 'memory/new.md', 'MEMORY.md', 'SOUL.md'].map(kept)).toEqual([
      'milk',
      'new',
      '# Nemory',
      'I am Scout'
    ])
    expect(existsSync(join(there, 'memory', 'gone.md'))).toBe(false)
    expect(JSON.parse(readFileSync(records(), 'utf8'))).toEqual({ items: 'newer' })
  })

  // What this doesn't name, nobody knows is missing on the other computer.
  it('names what changed since the copy, whatever its size and date, and nothing else', async () => {
    write('notes/same.md', 'one')
    write('notes/gone.md', 'one')
    write('notes/touched.md', 'one')
    mkdirSync(join(home, 'empty'))
    const before = { items: 'of Scout', work: [1] }
    const { packed } = await packBotFolder(home, packedAt(), before)
    const changed = (records = before) => changedSinceCopy(home, records, packed)
    expect(await changed()).toEqual({ files: [], records: [] })
    const at = lstatSync(join(home, 'notes/same.md')).mtime
    utimesSync(write('notes/same.md', 'two'), at, at)
    write('notes/touched.md', 'one')
    rmSync(join(home, 'notes/gone.md'))
    rmSync(join(home, 'empty'), { recursive: true })
    write('notes/new.md', 'new')
    expect(await changed({ ...before, work: [2] })).toEqual({
      files: ['empty', 'notes/gone.md', 'notes/new.md', 'notes/same.md'],
      records: ['work']
    })
  })

  it.skipIf(process.platform === 'win32')('names a link out of the folder only once', async () => {
    const { packed } = await packBotFolder(home, packedAt(), {})
    symlinkSync('/etc', join(home, 'etc'))
    expect((await changedSinceCopy(home, {}, packed)).files).toEqual(['etc'])
    rmSync(packedAt())
    // No copy can hold it: else the bot would be copied for ever.
    const next = await packBotFolder(home, packedAt(), {})
    expect((await changedSinceCopy(home, {}, next.packed)).files).toEqual([])
  })

  // Every comparison would find it changed, and the bot would be copied for ever.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'is refused with the name of a file that cannot be read',
    async () => {
      const secret = write('files/secret', 'one')
      const { packed } = await packBotFolder(home, packedAt(), {})
      chmodSync(secret, 0)
      expect((await changedSinceCopy(home, {}, packed)).files).toEqual(['files/secret'])
      rmSync(packedAt())
      await expect(packBotFolder(home, packedAt(), {})).rejects.toMatchObject({
        reason: 'unreadable',
        path: 'files/secret'
      })
    }
  )

  // A new owner would get the keys its old one typed for its tools, or what was sent to their webhooks.
  it('sends a new owner only what is theirs, and names what else the bot has there', async () => {
    write('memory/work.md', 'remembered')
    write('skills/notes/SKILL.md', 'a skill')
    write('.claude/skills/triage/SKILL.md', 'a skill of Claude')
    write('.claude/settings.json', 'a secret')
    write('.orca/bot-tools.json', 'a secret')
    write('webhook-calls/call_1.untrusted.json', 'a secret')
    write('report.md', 'a secret')
    const only = HOME_FOR_NEW_OWNER
    const { packed, leftOut } = await packBotFolder(home, packedAt(), {}, undefined, only)
    expect(readFileSync(packedAt(), 'latin1')).not.toContain('a secret')
    expect([...packed.files.keys()].toSorted()).toEqual([
      '.claude/skills/triage/SKILL.md',
      'MEMORY.md',
      'SOUL.md',
      'bot.json',
      'memory/work.md',
      'skills/notes/SKILL.md'
    ])
    expect(leftOut).toEqual(['report.md'])
    expect(await staysOf(home, only)).toEqual(leftOut)
    write('.orca/bot-tools.json', 'another')
    expect(await changedSinceCopy(home, {}, packed, only)).toEqual({ files: [], records: [] })
  })

  // The disk finds it as SOUL.md, and a move would try for ever.
  it('sends a new owner a file that is spelled otherwise where that is the same file', async () => {
    renameSync(join(home, 'SOUL.md'), join(home, 'soul.md'))
    const isSame = existsSync(join(home, 'SOUL.md'))
    const only = HOME_FOR_NEW_OWNER
    const packing = packBotFolder(home, packedAt(), {}, undefined, only)
    if (isSame) {
      // By its own name, as the disk there may tell the two apart.
      expect([...(await packing).packed.files.keys()]).toContain('SOUL.md')
    } else {
      await expect(packing).rejects.toMatchObject({ reason: 'absent', path: 'SOUL.md' })
    }
    expect(await staysOf(home, only)).toEqual(isSame ? [] : ['soul.md'])
  })

  it.skipIf(process.platform === 'win32')('names a file that may only now be run', async () => {
    const script = write('run.sh', 'one')
    chmodSync(script, 0o644)
    const { packed } = await packBotFolder(home, packedAt(), {})
    chmodSync(script, 0o755)
    expect((await changedSinceCopy(home, {}, packed)).files).toEqual(['run.sh'])
  })

  it('sends a file again that was written just before it was listed', async () => {
    const large = Buffer.alloc(100_000, 7)
    write('large.bin', large)
    const { sent } = await twice(() => {}, false)
    expect(sent).toBeGreaterThan(large.length)
  })

  it('asks for a whole copy where the earlier one is another or was changed', async () => {
    const { first, land } = await twice(() => {})
    await expect(land(2)).rejects.toThrow('changed')
    writeFileSync(join(first, 'SOUL.md'), 'I am Robin')
    await expect(land()).rejects.toThrow('changed')
  })

  it('takes no other file for one that is the same but for its bytes', async () => {
    const at = (path: string) => utimesSync(path, 1_700_000_000, 1_700_000_000)
    at(write('files/a', 'four'))
    const { first, land } = await twice(() => {})
    // As where two names are one: the other file's words, of the same length and date.
    writeFileSync(join(first, 'files', 'a'), 'FOUR')
    at(join(first, 'files', 'a'))
    await expect(land()).rejects.toMatchObject({ reason: 'changed', path: 'files/a' })
  })
})
