import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'
import {
  resolveInboundAttachments,
  type InboundAttachmentItem,
  type PlatformAttachmentAdapter
} from './connector-inbound-attachments'

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])

describe('resolveInboundAttachments invariants', () => {
  let dir: string | undefined
  afterEach(() => {
    setAgentSessionAttachmentStore(null)
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
      dir = undefined
    }
  })

  it('sniffs magic bytes instead of trusting sender MIME and keeps oversized-for-Pi images as path-only files', async () => {
    dir = mkdtempSync(join(tmpdir(), 'inbound-attach-'))
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    const storeSpy = vi.spyOn(store, 'storeFile')
    setAgentSessionAttachmentStore(store)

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
      listAttachments: (list) => list,
      downloadAttachment: async (item) => files[item.key]!
    }

    const resolved = await resolveInboundAttachments(adapter, items, { agent: 'pi' })

    expect(storeSpy).toHaveBeenCalledTimes(3)
    expect(resolved.inlineImagePaths).toHaveLength(1)
    expect(resolved.inlineImagePaths[0]).toMatch(/shot\.png$/)
    expect(resolved.promptLines[0]).toMatch(
      /^\[file: fake\.png \(application\/octet-stream, 16 bytes\), saved at .+fake\.png\]$/
    )
    expect(resolved.promptLines[1]).toMatch(
      /^\[image: shot\.png \(image\/png, 10 bytes\), saved at .+shot\.png\]$/
    )
    expect(resolved.promptLines[2]).toMatch(
      /^\[file: huge\.png \(image\/png, \d+ bytes\), saved at .+huge\.png\]$/
    )
    expect(resolved.notice).toBeNull()
  })
})
