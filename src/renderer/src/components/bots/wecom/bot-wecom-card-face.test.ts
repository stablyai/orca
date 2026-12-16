import { describe, expect, it } from 'vitest'
import type { BotWeComLink } from '../../../../../shared/bot-types'
import type { BotWeComView } from '@/lib/bot-wecom-state'
import { weComCardFace } from './bot-wecom-card-face'

const LINK: BotWeComLink = { wecomBotId: 'wb-demo-A7fQ2x' }

function view(bot: Record<string, unknown>): BotWeComView {
  return {
    status: 'ready',
    wecom: {
      bots: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the face reads only these five fields.
        {
          wecomBotId: 'wb-demo-A7fQ2x',
          botId: 'bot-scout',
          connectionState: 'connected',
          ownerWecomUserId: 'zhangsan',
          ...bot
        } as never
      ]
    }
  }
}

describe('weComCardFace', () => {
  it('tells the owner a takeover is not this computer’s fault, and how to take it back', () => {
    const face = weComCardFace(
      LINK,
      view({ connectionState: 'taken_over', failureReason: 'takeover' })
    )

    expect(face.kind).toBe('taken-over')
    expect(face.hint).toContain('Reconnect')
  })

  it('asks for the credential again when WeCom refused it, instead of retrying forever', () => {
    const face = weComCardFace(
      LINK,
      view({ connectionState: 'failed', failureReason: 'auth_error' })
    )

    expect(face.kind).toBe('auth-error')
    expect(face.hint).toContain('BotID')
  })

  it('shows the pairing code until an owner pairs', () => {
    const face = weComCardFace(
      LINK,
      view({ ownerWecomUserId: undefined, ownerName: undefined, pairingCode: '418203' })
    )

    expect(face.kind).toBe('unpaired')
    expect(face.pairingCode).toBe('418203')
  })

  it('shows a paired owner even when no display name is known', () => {
    const face = weComCardFace(LINK, view({ ownerWecomUserId: 'zhangsan' }))

    expect(face.description).not.toContain('not paired yet')
    expect(face.kind).toBe('connected')
  })

  it('reports a healthy connection without asking the owner for anything', () => {
    const face = weComCardFace(LINK, view({}))

    expect(face.kind).toBe('connected')
    expect(face.hint).toBeNull()
  })
})
