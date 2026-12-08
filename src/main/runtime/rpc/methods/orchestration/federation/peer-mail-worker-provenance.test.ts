import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'

it('upgrades existing peer mail without inventing worker provenance', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-peer-worker-migration-'))
  const path = join(dir, 'orchestration.db')
  try {
    const old = new OrchestrationDb(path)
    old.db.exec('ALTER TABLE peer_mail_messages DROP COLUMN recipient_dispatch_id')
    old.db.exec('ALTER TABLE peer_mail_messages DROP COLUMN recipient_payload_hash')
    old.linkPeerMailMessage({
      conversationId: 'peerconv_aaaaaaaaaaaa',
      peerFingerprint: 'peer',
      messageId: 'msg_aaaaaaaaaaaa',
      senderLabel: 'Remote'
    })
    old.close()
    const upgraded = new OrchestrationDb(path)
    try {
      expect(upgraded.getPeerMailMessage('msg_aaaaaaaaaaaa')).toMatchObject({
        conversation_id: 'peerconv_aaaaaaaaaaaa',
        recipient_dispatch_id: null,
        recipient_payload_hash: null
      })
    } finally {
      upgraded.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
