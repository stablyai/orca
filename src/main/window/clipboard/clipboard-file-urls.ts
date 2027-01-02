import { fileURLToPath } from 'node:url'
import { uriListLinks } from '#shared/clipboard/clipboard-uri-list'

export function clipboardFilePathsFromUrls(
  urls: readonly string[],
  platform: NodeJS.Platform
): string[] {
  if (urls.some((url) => !url.startsWith('file://') || url.startsWith('file:///.file/id='))) {
    return []
  }
  const paths = urls.map((url) => fileURLToPath(url, { windows: platform === 'win32' }))
  return paths.some((path) => path.includes('\0')) ? [] : paths
}

export function clipboardFilePathsFromUriList(buffer: Buffer, platform: NodeJS.Platform): string[] {
  if (buffer.byteLength > 256 * 1024) {
    return []
  }
  return clipboardFilePathsFromUrls(uriListLinks(buffer.toString('utf8')), platform)
}

/** GNOME copied-files payload: a copy/cut verb line, then one file URL per line. */
export function clipboardFilePathsFromGnomeCopiedFiles(
  buffer: Buffer,
  platform: NodeJS.Platform
): string[] {
  if (buffer.byteLength > 256 * 1024) {
    return []
  }
  const [verb, ...urls] = buffer
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (verb !== 'copy' && verb !== 'cut') {
    return []
  }
  return clipboardFilePathsFromUrls(urls, platform)
}
