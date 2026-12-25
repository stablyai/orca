import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { uploadLarkFileKey } from './lark-outbound-files'

describe('uploadLarkFileKey file_type selection', () => {
  it('uploads media extensions as stream so the key pairs with msg_type "file"', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-outbound-files-'))
    try {
      const uploads: { fileName: string; fileType: string }[] = []
      const client = {
        uploadImage: async () => ({ imageKey: 'img_k' }),
        uploadFile: async (input: { fileName: string; fileType: string }) => {
          uploads.push({ fileName: input.fileName, fileType: input.fileType })
          return { fileKey: `fk_${uploads.length}` }
        }
      }
      for (const name of ['clip.mp4', 'voice.opus', 'notes.txt', 'paper.pdf']) {
        writeFileSync(join(dir, name), 'x')
        await uploadLarkFileKey(client, { path: join(dir, name), name }, false)
      }
      // A key uploaded as mp4/opus is a media/audio resource on Feishu's side; pairing it
      // with msg_type "file" gets the send refused. Stream keys pair with file messages.
      expect(uploads.map((u) => [u.fileName, u.fileType])).toEqual([
        ['clip.mp4', 'stream'],
        ['voice.opus', 'stream'],
        ['notes.txt', 'stream'],
        ['paper.pdf', 'pdf']
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
