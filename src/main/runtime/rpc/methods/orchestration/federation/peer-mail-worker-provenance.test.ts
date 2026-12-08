import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { hashCanonical } from '../../../orchestration/mutations/orchestration-mutation-receipt'
import { peerMailRequestHash, peerMailRequestMatches } from './peer-mail-worker-provenance'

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

it('keeps legacy proofs valid only for the original request', () => {
  const request = {
    conversationId: 'peerconv_aaaaaaaaaaaa',
    messageId: 'msg_aaaaaaaaaaaa',
    to: 'term_worker',
    senderLabel: 'Original computer',
    subject: 'Continue',
    body: 'Review the code.',
    sender: { name: 'Agent', computer: 'Original computer' }
  }
  const legacy = hashCanonical(request)
  const current = peerMailRequestHash(request)!
  const renamed = {
    ...request,
    senderLabel: 'Renamed computer',
    sender: { ...request.sender, computer: 'Renamed computer' }
  }
  expect(peerMailRequestMatches(request, legacy)).toBe(true)
  expect(peerMailRequestMatches(renamed, legacy)).toBe(false)
  expect(peerMailRequestMatches(renamed, current)).toBe(true)
  expect(peerMailRequestMatches({ ...renamed, to: 'term_other' }, current)).toBe(false)
  expect(peerMailRequestMatches({ ...renamed, body: 'Changed' }, current)).toBe(false)
  expect(
    peerMailRequestMatches({ ...renamed, sender: { ...renamed.sender, name: 'Other' } }, current)
  ).toBe(false)
})
