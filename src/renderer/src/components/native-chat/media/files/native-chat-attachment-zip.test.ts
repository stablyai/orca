import { unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import { chatAttachmentZip } from '@/components/native-chat/media/files/native-chat-attachment-zip'

it('preserves every file when ZIP entries would collide on a case-insensitive volume', async () => {
  const paths = [
    '/one/report.txt',
    'C:\\two\\REPORT.txt',
    '/three/report copy.txt',
    '/four/report.txt'
  ]
  const chunks = chatAttachmentZip(
    paths,
    async ({ path }) => {
      const bytes = Buffer.from(path)
      return {
        snapshot: 'a'.repeat(64),
        size: bytes.length,
        bytesRead: bytes.length,
        contentBase64: bytes.toString('base64'),
        eof: true
      }
    },
    new AbortController().signal
  )
  const entries = unzipSync(Buffer.concat(await Array.fromAsync(chunks)))
  expect(
    Object.entries(entries).map(([name, bytes]) => [name, new TextDecoder().decode(bytes)])
  ).toEqual([
    ['report.txt', '/one/report.txt'],
    ['REPORT copy 2.txt', 'C:\\two\\REPORT.txt'],
    ['report copy.txt', '/three/report copy.txt'],
    ['report copy 3.txt', '/four/report.txt']
  ])
})
