import { describe, expect, it } from 'vitest'
import { readAgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { peerMailSenderSnapshot, stripPeerMailSenderBotIdentity } from './peer-mail-sender-snapshot'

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
  it('persists botId and botHostId for paired bot mail with mascot or upload avatars', () => {
    const mascot = parseSnapshot(
      peerMailSenderSnapshot(
        'bot:scout on Studio Mac',
        {
          name: 'Scout',
          agent: 'claude',
          computer: 'Studio Mac',
          hostId: 'install_studio',
          bot: { id: 'bot_scout', name: 'Scout', avatar: 'mascot:B1' }
        },
        { ownInstallationId: 'install_local' }
      )
    )
    expect(mascot).toMatchObject({
      name: 'Scout',
      bot: true,
      botAvatar: 'mascot:B1',
      botId: 'bot_scout',
      botHostId: 'install_studio',
      host: 'Studio Mac'
    })

    const upload = parseSnapshot(
      peerMailSenderSnapshot(
        'bot:pixel on Studio Mac',
        {
          name: 'Pixel',
          agent: 'claude',
          computer: 'Studio Mac',
          hostId: 'install_studio',
          bot: { id: 'bot_pixel', name: 'Pixel', avatar: 'upload:v1' }
        },
        { ownInstallationId: 'install_local' }
      )
    )
    expect(upload).toMatchObject({
      name: 'Pixel',
      bot: true,
      botId: 'bot_pixel',
      botHostId: 'install_studio',
      host: 'Studio Mac'
    })
    expect(upload?.botAvatar).toBeUndefined()
  })

  it('strips both botId and botHostId and marks teammate: true for teammate mail', () => {
    const stripped = stripPeerMailSenderBotIdentity({
      name: 'Teammate Bot',
      agent: 'claude',
      computer: 'Studio Mac',
      hostId: 'install_studio',
      bot: { id: 'bot_pixel', name: 'Pixel', avatar: 'mascot:A1' }
    })
    const sender = parseSnapshot(
      peerMailSenderSnapshot('bot:spoof on Studio Mac', stripped, {
        ownInstallationId: 'install_local',
        verifiedHostId: 'install_studio',
        teammate: true
      })
    )
    expect(sender).toMatchObject({
      name: 'Pixel',
      bot: true,
      botAvatar: 'mascot:A1',
      host: 'Studio Mac',
      teammate: true
    })
    expect(sender?.botId).toBeUndefined()
    expect(sender?.botHostId).toBeUndefined()
  })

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

  it('omits botId and botHostId for non-bot senders', () => {
    const sender = parseSnapshot(
      peerMailSenderSnapshot(
        'term_1 on Studio Mac',
        {
          name: 'Worker',
          agent: 'codex',
          computer: 'Studio Mac',
          hostId: 'install_studio'
        },
        { ownInstallationId: 'install_local' }
      )
    )
    expect(sender?.bot).toBeUndefined()
    expect(sender?.botId).toBeUndefined()
    expect(sender?.botHostId).toBeUndefined()
  })
})
