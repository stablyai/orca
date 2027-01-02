import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import { HeadlessEmulator } from './headless-emulator'
import { KittyPlaceholderImages } from './kitty-placeholder-images'
import { SessionEmulatorSlot } from '../sessions/session-emulator-slot'
import {
  buildOutputPlaneHandoverState,
  hydrateOutputPlaneHandoverState
} from '../sessions/session-handover-state'

const MIB = 1024 * 1024
/** Every image a cell can name in these tests. */
const ANY: ReadonlySet<number> = new Set([1, 2, 3, 7, 9, 65280])
const open: KittyPlaceholderImages[] = []

function createTerminal() {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 24 })
  const images = KittyPlaceholderImages.of(emulator)
  open.push(images)
  return {
    images,
    print: (...commands: string[]) =>
      emulator.write(commands.map((command) => `\x1b_G${command}\x1b\\`).join('')),
    write: (data: string) => emulator.write(data)
  }
}

/** Image ids a rebuilt view would show, oldest first. */
function restoredIds(
  images: KittyPlaceholderImages,
  screen: TerminalBufferKind = 'normal'
): string[] {
  return images
    .replayCommands(ANY, screen)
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
    expect(images.replayCommands(ANY, 'normal')).toEqual([
      '\x1b_Ga=t,i=65280,f=100,q=2,m=0;AAAABBBBCC==\x1b\\',
      '\x1b_Ga=p,U=1,q=2,i=65280,p=3,c=15,r=3\x1b\\'
    ])
  })

  it('does not replay an upload interrupted by a delete when the last chunk arrives', async () => {
    const { images, print } = createTerminal()
    await print(
      'a=T,U=1,i=9,f=24,s=1,v=1;AAD/',
      'a=T,U=1,i=7,f=24,s=2,v=1,m=1;/wAA',
      'a=d,d=i,i=7',
      'm=0;AP8A'
    )
    expect(restoredIds(images)).toEqual(['9'])
  })

  it('follows deletes, replacements and terminal resets', async () => {
    const { images, print, write } = createTerminal()
    const show = (id: number, payload: string) => `a=T,U=1,i=${id};${payload}`
    await print(show(1, 'AAAA'), show(2, 'BBBB'), show(3, 'CCCC'))
    await print('a=d,d=I,i=2', 'a=d')
    expect(restoredIds(images)).toEqual(['1', '3'])
    await print(show(1, 'DDDD'))
    expect(images.replayCommands(ANY, 'normal').join('')).not.toContain('AAAA')
    expect(restoredIds(images)).toEqual(['3', '1'])
    // A new upload removes the old placements; an image drawn at the cursor has no placeholder cells.
    await print('a=t,i=1;EEEE', 'a=T,i=3;FFFF')
    expect(restoredIds(images)).toEqual([])
    await print('a=p,U=1,i=1')
    expect(restoredIds(images)).toEqual(['1'])
    await write('\x1bc')
    expect(images.replayCommands(ANY, 'normal')).toEqual([])
    await print(show(1, 'AAAA'))
    await write('\x1b[!p')
    expect(images.replayCommands(ANY, 'normal')).toEqual([])
  })

  it('gives each screen back only its own placements', async () => {
    const { images, print, write } = createTerminal()
    const placements = (screen: TerminalBufferKind) =>
      images.replayCommands(ANY, screen).flatMap((command) => /,p=(\d+)/.exec(command)?.[1] ?? [])
    await print('a=T,U=1,i=7,p=1;AAAA', 'a=T,U=1,i=9,p=1;BBBB')
    await write('\x1b[?1049h')
    await print('a=T,U=1,i=7,p=2;AAAA')
    expect(placements('normal')).toEqual(['1', '1'])
    expect(placements('alternate')).toEqual(['2'])
    await print('a=d,d=I,i=7', 'a=d,d=I,i=9')
    expect(placements('alternate')).toEqual([])
    expect(restoredIds(images)).toEqual(['9', '7'])
    await print('a=p,U=1,i=7,p=3')
    await write('\x1b[?1049l')
    expect(placements('alternate')).toEqual([])
    await print('a=d,d=I,i=7')
    expect(restoredIds(images)).toEqual(['9'])
  })

  it('puts an image drawn at the cursor back on the row it moved to, and only while it shows', async () => {
    const { images, print, write } = createTerminal()
    const cells = (screen: TerminalBufferKind, paintedSeq?: number) =>
      images
        .replayCommands(new Set(), screen, paintedSeq)
        .flatMap((command) => /Ga=p,C=1,(R=\d+,L=\d+),q=2,i=7/.exec(command)?.[1] ?? [])
    const draw = 'a=T,i=7,f=100,c=10,r=4,C=1;AAAA'
    await write('\x1b[?1049h\x1b[5;3H')
    await print(draw)
    expect(cells('alternate')).toEqual(['R=5,L=3'])
    expect(cells('normal')).toEqual([])
    images.markSnapshot(100)
    await write('\x1b[24;1H\n\n')
    expect(cells('alternate')).toEqual(['R=3,L=3'])
    // A view painted at the mark still gets the scroll itself.
    expect(cells('alternate', 100)).toEqual(['R=5,L=3'])
    // The full screen reuses the image's line at the bottom once it scrolls off.
    await write('\n\n\n')
    expect(cells('alternate')).toEqual([])
    await write('\x1b[5;3H')
    await print('a=p,i=7,c=10,r=4,C=1')
    expect(cells('alternate')).toEqual(['R=5,L=3'])
    await write('\x1b[10;1H\x1b[J')
    expect(cells('alternate')).toEqual(['R=5,L=3'])
    await write('\x1b[2J')
    expect(cells('alternate')).toEqual([])
    await print(draw)
    await write('\x1b[?1049l\x1b[?1049h')
    expect(cells('alternate')).toEqual([])
  })

  it('keeps the file bytes the pane was shown, never the path', async () => {
    const { images, print } = createTerminal()
    const path = '/tmp/shot.png'
    await print(`a=T,U=1,i=1,f=100,t=f;${Buffer.from(path).toString('base64')}`)
    expect(images.replayCommands(ANY, 'normal')).toEqual([])
    images.fileRead({ path: '/tmp/other.png' }, { base64: 'XXXX' })
    images.fileRead({ path, offset: 0 }, { base64: 'AAAA' })
    images.fileRead({ path, offset: 0 }, { base64: 'ZZZZ' })
    expect(images.replayCommands(ANY, 'normal')[0]).toBe('\x1b_Ga=t,i=1,f=100,q=2,m=0;AAAA\x1b\\')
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

  it('survives suspension, a daemon handover and an app restart', async () => {
    const recreateOptions = { scrollback: 100 }
    const slotOptions = { recreateOptions, canSuspend: () => true, idleSuspendMs: null }
    const slot = new SessionEmulatorSlot({
      emulator: new HeadlessEmulator({ cols: 80, rows: 24, ...recreateOptions }),
      ...slotOptions
    })
    slot.writeFireAndForget(
      'one\r\n\x1b_Ga=T,U=1,i=7,p=2,f=100,c=9,r=4,m=1;AAAA\x1b\\\x1b_Gm=0;BBBB\x1b\\' +
        '\x1b[5;3H\x1b_Ga=T,i=9,f=100,c=10,r=4,C=1;CCCC\x1b\\' +
        '\x1b_Ga=T,U=1,i=3,f=100,m=1;DDDD\x1b\\'
    )
    expect(slot.suspendNow()).toBe(true)
    slot.markImages(100)
    slot.writeFireAndForget('\x1b[24;1H\n\n')
    // A view painted from the suspended screen still gets the scroll itself.
    expect(slot.saveImages(100)[1].cursorPlacements.normal[0]).toContain('R=5,L=3')
    slot.writeFireAndForget('\x1b_Gm=1;FF')
    const state = buildOutputPlaneHandoverState({
      checkpoint: slot.exportCheckpoint(),
      images: slot.exportImages(),
      outputSequence: 0,
      streamOpened: true,
      pendingOutputRecords: [],
      pendingOutputSeq: 0,
      pendingOutputOverflowed: false
    })
    slot.dispose()
    const handed = hydrateOutputPlaneHandoverState(JSON.parse(JSON.stringify(state)))
    const successor = new SessionEmulatorSlot({
      initialCheckpoint: handed.checkpoint,
      initialImages: handed.images,
      ...slotOptions
    })
    successor.writeFireAndForget('FF\x1b\\\x1b_Gm=0;EEEE\x1b\\')
    const { images, write } = createTerminal()
    await write(successor.getSnapshot()!.snapshotAnsi)
    images.restore(successor.saveImages())
    successor.dispose()
    expect(images.replayCommands(ANY, 'normal')).toEqual([
      '\x1b_Ga=t,i=7,f=100,q=2,m=0;AAAABBBB\x1b\\',
      '\x1b_Ga=p,U=1,q=2,i=7,p=2,c=9,r=4\x1b\\',
      '\x1b_Ga=t,i=9,f=100,q=2,m=0;CCCC\x1b\\',
      '\x1b_Ga=p,C=1,R=3,L=3,q=2,i=9,c=10,r=4\x1b\\',
      '\x1b_Ga=t,i=3,f=100,q=2,m=0;DDDDFFFFEEEE\x1b\\',
      '\x1b_Ga=p,U=1,q=2,i=3\x1b\\'
    ])
  })
})
