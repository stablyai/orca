import { expect, it } from 'vitest'
import { readClipboardCopiedFilePaths } from './clipboard-copied-file-paths'

function clipboardWith(formats: Record<string, string | Buffer>): {
  readBuffer: (format: string) => Buffer
} {
  return {
    readBuffer: (format) => {
      const value = formats[format]
      return value === undefined
        ? Buffer.alloc(0)
        : typeof value === 'string'
          ? Buffer.from(value, 'utf8')
          : value
    }
  }
}

it('reads the GNOME copied-files payload Orca writes on Linux', async () => {
  const paths = await readClipboardCopiedFilePaths(
    clipboardWith({
      'x-special/gnome-copied-files': 'copy\nfile:///home/me/a%20b.txt\nfile:///home/me/c.txt'
    }),
    'linux'
  )

  expect(paths).toEqual(['/home/me/a b.txt', '/home/me/c.txt'])
})

it('accepts a cut verb in a GNOME copied-files payload', async () => {
  const paths = await readClipboardCopiedFilePaths(
    clipboardWith({ 'x-special/gnome-copied-files': 'cut\r\nfile:///home/me/a.txt\r\n' }),
    'linux'
  )

  expect(paths).toEqual(['/home/me/a.txt'])
})

it('rejects a GNOME payload without a copy or cut verb', async () => {
  const paths = await readClipboardCopiedFilePaths(
    clipboardWith({ 'x-special/gnome-copied-files': 'file:///home/me/a.txt' }),
    'linux'
  )

  expect(paths).toEqual([])
})

it('keeps preferring a text/uri-list over the GNOME payload', async () => {
  const paths = await readClipboardCopiedFilePaths(
    clipboardWith({
      'text/uri-list': 'file:///kde/a.txt\r\n',
      'x-special/gnome-copied-files': 'copy\nfile:///gnome/b.txt'
    }),
    'linux'
  )

  expect(paths).toEqual(['/kde/a.txt'])
})

it('rejects non-file URLs in a GNOME payload', async () => {
  const paths = await readClipboardCopiedFilePaths(
    clipboardWith({ 'x-special/gnome-copied-files': 'copy\nhttps://example.com/a.txt' }),
    'linux'
  )

  expect(paths).toEqual([])
})
