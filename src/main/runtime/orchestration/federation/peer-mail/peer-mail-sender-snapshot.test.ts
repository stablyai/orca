import { describe, expect, it } from 'vitest'
import { readAgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { peerMailSenderSnapshot } from './peer-mail-sender-snapshot'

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
})
