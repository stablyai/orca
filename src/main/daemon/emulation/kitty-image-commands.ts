import { INLINE_IMAGE_STORAGE_LIMIT_MB } from '#shared/terminal/images/terminal-inline-images-settings'

export const MAX_REPLAY_PIXELS = (INLINE_IMAGE_STORAGE_LIMIT_MB * 1_000_000) / 4

/** Whole base64 groups, small enough that xterm can yield between writes. */
const REPLAY_PAYLOAD_CHARS = 64 * 1024

export const TRANSMISSION_KEYS = ['i', 'f', 's', 'v', 'o'] as const
export const PLACEMENT_KEYS = ['i', 'p', 'x', 'y', 'w', 'h', 'X', 'Y', 'c', 'r', 'z'] as const

export type KittyCommand = ReadonlyMap<string, string>

export function parseCommand(control: string): KittyCommand {
  const command = new Map<string, string>()
  for (const field of control.split(',')) {
    const [, key, value] = /^([a-zA-Z])=(-?\d{1,10}|[a-zA-Z])$/.exec(field) ?? []
    if (key && value) {
      command.set(key, value)
    }
  }
  return command
}

export function controlFor(command: KittyCommand, keys: readonly string[]): string {
  return keys.flatMap((key) => (command.has(key) ? [`${key}=${command.get(key)}`] : [])).join(',')
}

/** Pixels the addon keeps for one placement, which holds only its source rectangle. */
export function placedPixels(
  image: { command: KittyCommand; payload: string },
  placement: KittyCommand
): number {
  const number = (command: KittyCommand, key: string): number => Number(command.get(key) ?? 0)
  let width = number(image.command, 's')
  let height = number(image.command, 'v')
  if (image.command.get('f') === '100') {
    const header = Buffer.from(image.payload.slice(0, 32), 'base64')
    if (image.command.get('o') === 'z' || header.length < 24) {
      return MAX_REPLAY_PIXELS
    }
    width = header.readUInt32BE(16)
    height = header.readUInt32BE(20)
  }
  const placedWidth = Math.min(number(placement, 'w') || width, width - number(placement, 'x'))
  const placedHeight = Math.min(number(placement, 'h') || height, height - number(placement, 'y'))
  return Math.max(0, placedWidth) * Math.max(0, placedHeight)
}

export function asciiText(data: Uint32Array, start: number, end: number): string {
  return Buffer.from(data.subarray(start, end)).toString('latin1')
}

export function fileKey(path: string, offset: number, length: number | undefined): string {
  return JSON.stringify([path, offset, length ?? null])
}

export function transmitCommands(image: { command: KittyCommand; payload: string }): string[] {
  const { payload } = image
  const commands: string[] = []
  for (let start = 0; start < payload.length; start += REPLAY_PAYLOAD_CHARS) {
    const end = start + REPLAY_PAYLOAD_CHARS
    const control = start === 0 ? `a=t,${controlFor(image.command, TRANSMISSION_KEYS)},` : ''
    commands.push(
      `\x1b_G${control}q=2,m=${end < payload.length ? 1 : 0};${payload.slice(start, end)}\x1b\\`
    )
  }
  return commands
}
