import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { KittyPlaceholderImages } from './kitty-placeholder-images'

const MIB = 1024 * 1024
/** Every image a cell can name in these tests. */
const ANY: ReadonlySet<number> = new Set([1, 2, 3, 7, 9, 65280])
const open: KittyPlaceholderImages[] = []

function createTerminal() {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 24 })
  const images = new KittyPlaceholderImages(emulator.responderParser)
  open.push(images)
  return {
    images,
    print: (...commands: string[]) =>
      emulator.write(commands.map((command) => `\x1b_G${command}\x1b\\`).join('')),
    write: (data: string) => emulator.write(data)
  }
}

/** Image ids a rebuilt view would show, oldest first. */
function restoredIds(images: KittyPlaceholderImages, ids = ANY): string[] {
  return images
    .replayCommands(ids)
    .flatMap((command) => /Ga=p,U=1,q=2,i=(\d+)/.exec(command)?.[1] ?? [])
}

/** Whether any object still reachable from the cache holds these bytes. */
function holdsPayload(images: KittyPlaceholderImages, payload: string): boolean {
  return inspect(images, { depth: null, maxStringLength: null }).includes(payload)
}

afterEach(() => {
  open.splice(0).forEach((images) => images.dispose())
})

describe('KittyPlaceholderImages', () => {
  it('rebuilds a chunked image and its placement with replies off', async () => {
    const { images, print } = createTerminal()
    await print('a=T,U=1,f=100,i=65280,p=3,c=15,r=3,q=1,m=1;AAAA', 'm=1;BBBB', 'm=0;CC==')
    expect(images.replayCommands(ANY)).toEqual([
      '\x1b_Ga=t,i=65280,f=100,q=2,m=0;AAAABBBBCC==\x1b\\',
      '\x1b_Ga=p,U=1,q=2,i=65280,p=3,c=15,r=3\x1b\\'
    ])
  })

  it('rebuilds the same images from its own replay, split where a payload is large', async () => {
    const first = createTerminal()
    const payload = 'ABCD'.repeat(50_000)
    await first.print(`a=t,i=7,f=32,s=9,v=9,o=z;${payload}`, 'a=p,U=1,i=7,c=2,r=1')
    const replay = first.images.replayCommands(ANY)
    expect(replay).toHaveLength(5)
    const second = createTerminal()
    await second.write(replay.join(''))
    expect(second.images.replayCommands(ANY)).toEqual(replay)
  })

  it('follows deletes, replacements and terminal resets', async () => {
    const { images, print, write } = createTerminal()
    const show = (id: number, payload: string) => `a=T,U=1,i=${id};${payload}`
    await print(show(1, 'AAAA'), show(2, 'BBBB'), show(3, 'CCCC'))
    await print('a=d,d=I,i=2', 'a=d')
    expect(restoredIds(images)).toEqual(['1', '3'])
    await print(show(1, 'DDDD'))
    expect(images.replayCommands(ANY).join('')).not.toContain('AAAA')
    expect(restoredIds(images)).toEqual(['3', '1'])
    // A new upload removes the old placements; an image drawn at the cursor has no placeholder cells.
    await print('a=t,i=1;EEEE', 'a=T,i=3;FFFF')
    expect(restoredIds(images)).toEqual([])
    await print('a=p,U=1,i=1')
    expect(restoredIds(images)).toEqual(['1'])
    await write('\x1bc')
    expect(images.replayCommands(ANY)).toEqual([])
    await print(show(1, 'AAAA'))
    await write('\x1b[!p')
    expect(images.replayCommands(ANY)).toEqual([])
  })

  it('replays only named images, the newest that fit the decoded pool, newest last', async () => {
    const { images, print } = createTerminal()
    const png = Buffer.alloc(24)
    png.writeUInt32BE(2000, 16)
    png.writeUInt32BE(1500, 20)
    const show = (id: number) => `a=T,U=1,f=100,i=${id};${png.toString('base64')}`
    // An id above 24 bits: its cells' colour spells only 7.
    await print(...[1, 2, 3, 0x01000007].map(show), 'a=T,U=1,f=32,s=2000,v=1500,w=100,h=100,i=9;AA')
    const idsFor = (...ids: number[]) => restoredIds(images, new Set(ids))
    expect(idsFor(1)).toEqual(['1'])
    expect(idsFor()).toEqual([])
    // 3M pixels each, of 8M.
    expect(idsFor(1, 2, 3, 7, 9)).toEqual(['3', '16777223', '9'])
  })

  it('keeps the file bytes the pane was shown, never the path', async () => {
    const { images, print } = createTerminal()
    const path = '/tmp/shot.png'
    await print(`a=T,U=1,i=1,f=100,t=f;${Buffer.from(path).toString('base64')}`)
    expect(images.replayCommands(ANY)).toEqual([])
    images.fileRead({ path: '/tmp/other.png' }, { base64: 'XXXX' })
    images.fileRead({ path, offset: 0 }, { base64: 'AAAA' })
    images.fileRead({ path, offset: 0 }, { base64: 'ZZZZ' })
    expect(images.replayCommands(ANY)[0]).toBe('\x1b_Ga=t,i=1,f=100,q=2,m=0;AAAA\x1b\\')
  })

  it('drops the oldest images past the limit of one terminal and of all terminals', async () => {
    const terminals = Array.from({ length: 6 }, createTerminal)
    const [first] = terminals
    const threeMib = 'A'.repeat(3 * MIB)
    await first.print(`a=T,U=1,i=9;${'A'.repeat(9 * MIB)}`)
    expect(restoredIds(first.images)).toEqual([])
    for (const { print } of terminals) {
      await print(...[1, 2, 3].map((id) => `a=T,U=1,i=${id};${threeMib}`))
    }
    expect(terminals.map(({ images }) => restoredIds(images))).toEqual([
      [],
      ['2', '3'],
      ['2', '3'],
      ['2', '3'],
      ['2', '3'],
      ['2', '3']
    ])
  })

  it('holds no bytes of an image once it is reset, deleted, evicted or aborted', async () => {
    const { images, print, write } = createTerminal()
    const upload = 'a=T,U=1,i=1;SENTINEL'
    await print(upload)
    expect(holdsPayload(images, 'SENTINEL')).toBe(true)
    await write('\x1bc')
    expect(holdsPayload(images, 'SENTINEL')).toBe(false)
    await print(upload)
    await print('a=d,d=I,i=1')
    expect(holdsPayload(images, 'SENTINEL')).toBe(false)
    await print('a=T,U=1,i=1,m=1;SENTINEL')
    await write('\x1b_Gm=1;SENTINEL\x18')
    expect(holdsPayload(images, 'SENTINEL')).toBe(false)

    // Other terminals push this upload out while its command is still open.
    await write('\x1b_Ga=T,U=1,i=1;SENTINEL')
    const sixMib = 'A'.repeat(6 * MIB)
    for (let count = 0; count < 6; count++) {
      await createTerminal().print(`a=T,U=1,i=1;${sixMib}`)
    }
    expect(holdsPayload(images, 'SENTINEL')).toBe(false)
  })
})
