import { describe, expect, it } from 'vitest'
import { readAgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  peerMailSenderSnapshot,
  type PeerMailSenderSnapshotOptions
} from './peer-mail-sender-snapshot'

function parseSnapshot(json: string | undefined) {
  expect(json).toBeDefined()
  const parsed: unknown = JSON.parse(json!)
  const sender =
    typeof parsed === 'object' && parsed !== null && 'sender' in parsed ? parsed.sender : undefined
  const source = readAgentMessageSource({
    kind: 'agent',
    senders: [sender],
    orchestration: null
  })
  return source?.senders[0]
}

describe('peerMailSenderSnapshot', () => {
  it('fails closed on self-claimed ownInstallationId and drops botHostId when ownInstallationId is unknown', () => {
    const wire = {
      name: 'Pixel',
      computer: 'Studio Mac',
      hostId: 'install_local',
      bot: { id: 'bot_pixel', name: 'Pixel', avatar: 'upload:v1' }
    }
    const selfClaimed = parseSnapshot(
      peerMailSenderSnapshot('bot:pixel on Studio Mac', wire, {
        ownInstallationId: 'install_local'
      })
    )
    expect(selfClaimed?.botId).toBeUndefined()
    expect(selfClaimed?.botHostId).toBeUndefined()

    const unknownOwn = parseSnapshot(
      peerMailSenderSnapshot('bot:pixel on Studio Mac', { ...wire, hostId: 'install_studio' })
    )
    expect(unknownOwn?.botId).toBe('bot_pixel')
    expect(unknownOwn?.botHostId).toBeUndefined()
  })

  it('prefers verifiedHostId over self-reported wire hostId', () => {
    const sender = parseSnapshot(
      peerMailSenderSnapshot(
        'bot:pixel on Studio Mac',
        {
          name: 'Pixel',
          computer: 'Studio Mac',
          hostId: 'install_spoofed',
          bot: { id: 'bot_pixel', name: 'Pixel', avatar: 'upload:v1' }
        },
        { ownInstallationId: 'install_local', verifiedHostId: 'install_verified_studio' }
      )
    )
    expect(sender?.botId).toBe('bot_pixel')
    expect(sender?.botHostId).toBe('install_verified_studio')
  })

  it('opens a sender only on the Orca its mail was verified to come from, never the one it names', () => {
    const chat = 'orca_session_id:0d31576f-309e-42f7-8cf4-7e79e47a2cc2'
    const originOf = (address: string, options?: PeerMailSenderSnapshotOptions) =>
      parseSnapshot(
        peerMailSenderSnapshot(
          'label',
          { name: 'Lead', computer: 'Box', address, hostId: 'install_a' },
          options
        )
      )?.origin
    const own = { ownInstallationId: 'install_b' }
    expect(originOf(chat, own)).toEqual({ address: chat })
    expect(originOf('term_a1', { ...own, verifiedHostId: 'install_v' })).toEqual({
      verifiedHostId: 'install_v',
      address: 'term_a1'
    })
    expect(originOf(chat, { ...own, verifiedHostId: 'install_b' })).toEqual({ address: chat })
    expect(originOf(chat, { verifiedHostId: 'install_v' })).toEqual({ address: chat })
    expect(originOf(chat, { ...own, teammate: true })).toBeUndefined()
    expect(originOf('dispatch:ctx_1', own)).toBeUndefined()
  })
})
