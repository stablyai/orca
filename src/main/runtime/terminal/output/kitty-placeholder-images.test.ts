import { afterEach, describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { KittyPlaceholderImages } from './kitty-placeholder-images'

const MIB = 1024 * 1024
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
function restoredIds(images: KittyPlaceholderImages): string[] {
  return images
    .replayCommands()
    .flatMap((command) => /Ga=p,U=1,q=2,i=(\d+)/.exec(command)?.[1] ?? [])
}

afterEach(() => {
  open.splice(0).forEach((images) => images.dispose())
})

describe('KittyPlaceholderImages', () => {
  it('rebuilds a chunked image and its placement with replies off', async () => {
    const { images, print } = createTerminal()
    await print('a=T,U=1,f=100,i=65280,p=3,c=15,r=3,q=1,m=1;AAAA', 'm=1;BBBB', 'm=0;CC==')
    expect(images.replayCommands()).toEqual([
      '\x1b_Ga=t,i=65280,f=100,q=2,m=0;AAAABBBBCC==\x1b\\',
      '\x1b_Ga=p,U=1,q=2,i=65280,p=3,c=15,r=3\x1b\\'
    ])
  })

  it('rebuilds the same images from its own replay, split where a payload is large', async () => {
    const first = createTerminal()
    const payload = 'ABCD'.repeat(50_000)
    await first.print(`a=t,i=7,f=32,s=9,v=9,o=z;${payload}`, 'a=p,U=1,i=7,c=2,r=1')
    const replay = first.images.replayCommands()
    expect(replay).toHaveLength(5)
    const second = createTerminal()
    await second.write(replay.join(''))
    expect(second.images.replayCommands()).toEqual(replay)
  })

  it('follows deletes, replacements and terminal resets', async () => {
    const { images, print, write } = createTerminal()
    const show = (id: number, payload: string) => `a=T,U=1,i=${id};${payload}`
    await print(show(1, 'AAAA'), show(2, 'BBBB'), show(3, 'CCCC'))
    await print('a=d,d=I,i=2', 'a=d')
    expect(restoredIds(images)).toEqual(['1', '3'])
    await print(show(1, 'DDDD'))
    expect(images.replayCommands().join('')).not.toContain('AAAA')
    expect(restoredIds(images)).toEqual(['3', '1'])
    // A new upload removes the old placements; an image drawn at the cursor has no placeholder cells.
    await print('a=t,i=1;EEEE', 'a=T,i=3;FFFF')
    expect(restoredIds(images)).toEqual([])
    await print('a=p,U=1,i=1')
    expect(restoredIds(images)).toEqual(['1'])
    await write('\x1bc')
    expect(images.replayCommands()).toEqual([])
    await print(show(1, 'AAAA'))
    await write('\x1b[!p')
    expect(images.replayCommands()).toEqual([])
  })

  it('keeps the file bytes the pane was shown, never the path', async () => {
    const { images, print } = createTerminal()
    const path = '/tmp/shot.png'
    await print(`a=T,U=1,i=1,f=100,t=f;${Buffer.from(path).toString('base64')}`)
    expect(images.replayCommands()).toEqual([])
    images.fileRead({ path: '/tmp/other.png' }, { base64: 'XXXX' })
    images.fileRead({ path, offset: 0 }, { base64: 'AAAA' })
    images.fileRead({ path, offset: 0 }, { base64: 'ZZZZ' })
    expect(images.replayCommands()[0]).toBe('\x1b_Ga=t,i=1,f=100,q=2,m=0;AAAA\x1b\\')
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
})
