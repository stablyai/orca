import { describe, expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import { attributeHotelBot, hotelBotHomeOf } from './hotel-bot-attribution'

describe('attributeHotelBot', () => {
  const atlas = {
    id: 'atlas',
    name: 'Atlas',
    avatarColor: '#e0733a',
    chatSessionId: 'atlas-home',
    folderWorkspaceId: 'home-a',
    hostId: 'local'
  } as const
  const remote = { ...atlas, id: 'remote', name: 'Remote', hostId: 'runtime:env-1' } as const
  const home = { id: 'home-a' }
  const chat = (chatSessionId: string, hostId = 'local') => ({
    hostId,
    worktreeId: 'folder:home-a',
    chatSessionId
  })

  it('gives a bot its Home Chat and every other chat in its home, on its own host', () => {
    const args = { bots: [atlas, remote], folder: home, ancestors: [] }
    expect(attributeHotelBot({ ...args, subject: chat('atlas-home') })?.name).toBe('Atlas')
    expect(attributeHotelBot({ ...args, subject: chat('atlas-side') })).toEqual({
      id: 'atlas',
      name: 'Atlas',
      color: '#e0733a'
    })
    // The same home id on another host is that host's bot's, never this one's.
    const remoteHome = { id: 'home-a', executionHostId: 'runtime:env-1' } as const
    const onRemote = { ...args, folder: remoteHome, subject: chat('atlas-side', 'runtime:env-1') }
    expect(attributeHotelBot(onRemote)?.name).toBe('Remote')
  })

  it('gives a bot a chat outside its home that the workspace links to it, and only to it', () => {
    const link: ExternalConversationLink = {
      source: 'slack',
      externalId: 'C1:1700000000.000100',
      sessionId: 'thread-chat',
      agent: 'claude',
      paneKey: 'structured-agent-session-thread-chat:leaf',
      bot: { kind: 'bot', botId: 'atlas' },
      createdAt: 1
    }
    const project = { id: 'project', externalConversations: [link] }
    const args = { bots: [atlas], folder: project, ancestors: [] }
    expect(attributeHotelBot({ ...args, subject: chat('thread-chat') })?.name).toBe('Atlas')
    // Another chat in that workspace is not linked, and the link names no other bot.
    expect(attributeHotelBot({ ...args, subject: chat('other-chat') })).toBeUndefined()
    const otherBot = { ...atlas, id: 'borealis', name: 'Borealis', folderWorkspaceId: 'home-b' }
    expect(
      attributeHotelBot({ ...args, bots: [otherBot], subject: chat('thread-chat') })
    ).toBeUndefined()
  })

  it('gives no bot a chat outside its home, nor one in a folder beneath it', () => {
    const subject = chat('elsewhere')
    expect(
      attributeHotelBot({ bots: [atlas], subject, folder: { id: 'project' }, ancestors: [] })
    ).toBeUndefined()
    expect(
      attributeHotelBot({ bots: [atlas], subject, folder: { id: 'nested' }, ancestors: [home] })
    ).toBeUndefined()
    // A terminal session there takes the bot of the folder it nests in, as the sidebar does.
    expect(
      attributeHotelBot({
        bots: [atlas],
        subject: { ...subject, chatSessionId: null },
        folder: { id: 'nested' },
        ancestors: [home]
      })?.name
    ).toBe('Atlas')
  })
})

describe('hotelBotHomeOf', () => {
  const atlas = { name: 'Atlas', folderWorkspaceId: 'home-a', hostId: 'local' } as const
  const borealis = { name: 'Borealis', folderWorkspaceId: 'home-b', hostId: 'local' } as const
  const remote = { name: 'Remote', folderWorkspaceId: 'home-a', hostId: 'runtime:env-1' } as const
  const bots = [atlas, borealis, remote]

  it('names the bot whose home the folder workspace is, each home its own bot', () => {
    expect(hotelBotHomeOf({ hostId: 'local', bots, folder: { id: 'home-a' } })).toBe(atlas)
    expect(hotelBotHomeOf({ hostId: 'local', bots, folder: { id: 'home-b' } })).toBe(borealis)
  })

  it('never takes another host’s bot with the same home id, nor a workspace that is no home', () => {
    expect(
      hotelBotHomeOf({ hostId: 'local', bots: [remote], folder: { id: 'home-a' } })
    ).toBeUndefined()
    expect(hotelBotHomeOf({ hostId: 'local', bots, folder: { id: 'project' } })).toBeUndefined()
    expect(hotelBotHomeOf({ hostId: 'local', bots, folder: undefined })).toBeUndefined()
  })
})
