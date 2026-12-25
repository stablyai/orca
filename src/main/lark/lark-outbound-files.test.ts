import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { uploadLarkFileKey } from './lark-outbound-files'
import type { LarkRestClient } from './lark-rest-client'

describe('uploadLarkFileKey', () => {
  // Regression: mp4/opus file_type only pairs with native media msg_type, but
  // this path sends msg_type 'file', so Feishu rejected the upload (#81582).
  it.each([
    ['clip.mp4', 'stream'],
    ['CLIP.MP4', 'stream'],
    ['voice.opus', 'stream'],
    ['report.pdf', 'pdf'],
    ['notes.docx', 'doc'],
    ['sheet.xlsx', 'xls'],
    ['deck.pptx', 'ppt'],
    ['archive.zip', 'stream']
  ])('uploads %s with file_type %s', async (name, fileType) => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-lark-outbound-'))
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
      const path = join(dir, name)
      writeFileSync(path, 'x')
      const uploadFile = vi.fn(async (_input?: Parameters<LarkRestClient['uploadFile']>[0]) => ({
        fileKey: 'file_k1'
      }))
      const client = { uploadImage: vi.fn(async () => ({ imageKey: 'img_k1' })), uploadFile }
      await expect(uploadLarkFileKey(client, { path, name }, false)).resolves.toBe('file_k1')
      expect(uploadFile).toHaveBeenCalledWith(expect.objectContaining({ fileType, fileName: name }))
  })
})
