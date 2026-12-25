import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { uploadLarkFileKey } from './lark-outbound-files'

describe('uploadLarkFileKey', () => {
  it('uploads mp4/opus as stream so the key can be sent as a file message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-outbound-'))
    try {
      const seen: string[] = []
      const client = {
        uploadImage: async () => ({ imageKey: 'img' }),
        uploadFile: async (input: { fileType: string }) => {
          seen.push(input.fileType)
          return { fileKey: 'file' }
        }
      }
      for (const name of ['clip.mp4', 'voice.opus', 'doc.pdf']) {
        const path = join(dir, name)
        writeFileSync(path, 'x')
        await uploadLarkFileKey(client as never, { path, name }, false)
      }
      // mp4/opus keys are media/audio resources; msg_type "file" needs "stream".
      expect(seen).toEqual(['stream', 'stream', 'pdf'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
