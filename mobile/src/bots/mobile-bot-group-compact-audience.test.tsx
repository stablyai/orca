import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  compactAudienceCases,
  compactLabel,
  compactRoom,
  compactRoomBots
} from '../../../src/shared/bots/bot-group-compact-audience.test-fixture'
import { botGroupReplyDraft } from '../../../src/shared/bots/bot-group-mentions'
import { botGroupPostReach } from '../../../src/shared/bots/bot-group-post-reach'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useMobileBotGroupComposer } from './use-mobile-bot-group-composer'

const bots = compactRoomBots.map((bot) => makeTestBot(bot))
const photos = vi.hoisted((): { images: { id: string }[] } => ({ images: [] }))
const host = vi.hoisted((): { hostCapabilities: string[] } => ({ hostCapabilities: [] }))
vi.mock('../components/host-connection/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => host
}))
vi.mock('lucide-react-native', () => ({ Users: 'Users' }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('./avatars/MobileBotAvatar', () => ({ MobileBotAvatar: 'MobileBotAvatar' }))
vi.mock('./host-bot-row-facts', () => ({
  mobileBotAvatarSource: () => undefined,
  mobileBotGroupFaces: () => []
}))
vi.mock('./core/use-bot-draft-images', () => ({ useBotDraftImages: () => photos }))

function read(text: string, group: ReturnType<typeof compactRoom>) {
  let read: ReturnType<typeof useMobileBotGroupComposer> | undefined
  function Probe() {
    read = useMobileBotGroupComposer(
      group,
      bots,
      { key: 'draft', text, edit: () => {} },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mocked photo hook takes the client.
      {} as RpcClient,
      true,
      () => {}
    )
    return null
  }
  act(() => void create(createElement(Probe)))
  return { label: read?.audience, recipientId: read?.recipientId }
}

beforeEach(() => {
  photos.images = []
  host.hostCapabilities = ['bots.group-compact.v1']
})

it.each(compactAudienceCases)(
  'compacts who the label names: $title',
  ({ replyMode, reply, draft, named, picked }) => {
    const group = compactRoom(replyMode)
    // The phone's Reply types the member's name first, so it adds to a name already there.
    const text = reply ? botGroupReplyDraft(reply, draft, group, bots) : draft
    const addressed = (['scout', 'sage'] as const).filter(
      (id) => id === reply || named.includes(id)
    )
    const ids = addressed.length > 0 ? addressed : picked
    expect(read(text, group)).toEqual({
      label: compactLabel(ids, addressed.length === 0),
      recipientId: ids.length === 1 ? ids[0] : null
    })
    if (ids.length === 0) {
      expect(() => botGroupPostReach(text, 0, group, bots)).toThrow()
      return
    }
    const { audience, command } = botGroupPostReach(text, 0, group, bots)
    expect([...audience].sort()).toEqual([...ids].sort())
    expect(command?.name).toBe('compact')
  }
)

it('reads names anywhere when the post stays words: on an older host, or with a photo', () => {
  const group = compactRoom({ kind: 'bot', botId: 'scout' })
  const draft = '/compact keep what @Sage said'
  expect(read(draft, group).label).toBe('Scout')
  photos.images = [{ id: 'photo-1' }]
  expect(read(draft, group).label).toBe('Sage')
  expect(botGroupPostReach(draft, 1, group, bots)).toEqual({ audience: ['sage'] })
  photos.images = []
  host.hostCapabilities = []
  expect(read(draft, group).label).toBe('Sage')
})

it('previews indented examples using the paired host’s routing rules', () => {
  const group = compactRoom({ kind: 'all' })
  const draft = 'Example:\n\n    @everyone\n\n@Scout check'
  expect(read(draft, group).recipientId).toBeNull()
  host.hostCapabilities = ['bots.group-indented-code.v1']
  expect(read(draft, group).recipientId).toBe('scout')
})
