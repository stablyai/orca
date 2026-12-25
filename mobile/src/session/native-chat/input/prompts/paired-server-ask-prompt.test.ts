import { describe, expect, it } from 'vitest'
import { PairedServerAskList } from '../../../../../../src/shared/rpc-contract/paired-server-asks-params'
import { translate } from '../../../../i18n/mobile-i18n'
import { pairedServerAskPrompt } from './paired-server-ask-prompt'

const wireCard = {
  messageId: 'msg-1',
  environmentId: 'env-1',
  serverName: 'dev-linux',
  botId: 'agent-1',
  botName: 'helper',
  botChatSessionId: 'chat-1',
  rootSession: 'orca_session_id:root',
  from: { label: 'Release runner', sender: null },
  subject: 'Deploy notes',
  body: 'Please read this first',
  createdAt: '2026-11-30T00:00:00.000Z'
}

function promptFromWire(card: Record<string, unknown>) {
  const [parsed] = PairedServerAskList.parse({ cards: [card] }).cards
  return pairedServerAskPrompt(parsed, translate)
}

describe('pairedServerAskPrompt across host versions', () => {
  it('answers a newer host per server and shows none of the server text', () => {
    const prompt = promptFromWire({ ...wireCard, kind: 'server_access' })
    expect(prompt.title).toBe('Let agents on dev-linux message bots here?')
    expect(prompt.description).toBeUndefined()
    expect(prompt.options.map(({ label, send }) => [label, send])).toEqual([
      ['Allow once', 'once'],
      ['Always allow', 'allow'],
      ['Not now', 'not_now']
    ])
    expect(JSON.stringify(prompt)).not.toMatch(/Release runner|Deploy notes|Please read/)
  })

  it('keeps an older host per-message card and its decisions', () => {
    const prompt = promptFromWire(wireCard)
    expect(prompt.title).toBe('Release runner wants to message helper on this computer')
    expect(prompt.description).toBe('Deploy notes\n\nPlease read this first')
    expect(prompt.options.map((option) => option.send)).toEqual(['once', 'always', 'deny'])
  })
})
