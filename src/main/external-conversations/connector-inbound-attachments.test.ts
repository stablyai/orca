import { describe, expect, it, vi } from 'vitest'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'
import {
  resolveInboundAttachments,
  type InboundAttachmentItem,
  type PlatformAttachmentAdapter
} from './connector-inbound-attachments'

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])

describe('resolveInboundAttachments invariants', () => {
  it('sniffs magic bytes instead of trusting sender MIME and keeps oversized-for-Pi images as path-only files', async () => {
    const overPi = Buffer.alloc(PI_UNSHRUNK_IMAGE_LIMITS.image + 1024)
    PNG_HEAD.copy(overPi)
    const files: Record<string, Buffer> = {
      spoofed: Buffer.from('not really a png'),
      rawPng: PNG_HEAD,
      bigForPi: overPi
    }
    const items: InboundAttachmentItem[] = [
      { key: 'spoofed', name: 'fake.png', mimeType: 'image/png', kind: 'image' },
      { key: 'rawPng', name: 'shot.bin', mimeType: 'application/octet-stream', kind: 'file' },
      { key: 'bigForPi', name: 'huge.png', mimeType: 'image/png', kind: 'image' }
    ]
    const adapter: PlatformAttachmentAdapter<InboundAttachmentItem[]> = {
      source: 'lark',
      listAttachments: (list) => list,
      downloadAttachment: async (item) => files[item.key]!
    }
    const saveFile = vi.fn(async (name: string) => `/store/${name}`)

    const resolved = await resolveInboundAttachments(adapter, items, {
      agent: 'pi',
      saveFile
    })

    // Each file saved exactly once.
    expect(saveFile).toHaveBeenCalledTimes(3)
    // Only rawPng is sniffed as PNG and within Pi's per-image limit.
    expect(resolved.inlineImagePaths).toEqual(['/store/shot.png'])
    expect(resolved.promptLines[0]).toMatch(/^\[file: fake\.png .*, saved at \/store\/fake\.png\]$/)
    expect(resolved.promptLines[1]).toMatch(
      /^\[image: shot\.png \(image\/png, 10 bytes\), saved at \/store\/shot\.png\]$/
    )
    expect(resolved.promptLines[2]).toMatch(
      /^\[file: huge\.png \(image\/png, \d+ bytes\), saved at \/store\/huge\.png\]$/
    )
    expect(resolved.notice).toBeNull()
  })
})
