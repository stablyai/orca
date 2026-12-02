import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ITEM_LINKS_FEATURE } from '../../../cloud/packages/connector-contract/src/item-links'
import { CONNECTOR_ACTIONS_PATH } from '../../shared/connector-action-contract'
import { CONNECTOR_PATHS } from '../../shared/connectors/connector-cloud-paths'
import { ConnectorCloud } from './connector-cloud'
import type { ConnectorMachine } from './connector-machine'
import { connectorOutboundBody } from './connector-item-links'
import { FakeConnectorCloud } from './fake-connector-cloud.test-fixture'

const TEXT = 'See [Header copy](item:737), [Old](item:9999) and `[Code](item:737)`.'
const SIGNS = new Set([ITEM_LINKS_FEATURE])
const only737 = async () => (number: number) => number === 737

describe('every agent text a connector request carries', () => {
  it('keeps a link to an item this computer has for a cloud that signs it, on every path', async () => {
    const facts = { cloudFeatures: SIGNS, known: only737 }
    const expected = 'See [Header copy](item:737), Old and `[Code](item:737)`.'
    const reply = {
      text: TEXT,
      review: { comments: [{ path: 'a.ts', line: 1, body: TEXT }] }
    }
    expect(await connectorOutboundBody(CONNECTOR_PATHS.replies, reply, facts)).toEqual({
      text: expected,
      review: { comments: [{ path: 'a.ts', line: 1, body: expected }] }
    })
    const events = {
      events: [
        { kind: 'reply', prose: TEXT },
        { kind: 'turn-ended', lastAssistantMessage: TEXT },
        { kind: 'activity', text: TEXT }
      ]
    }
    expect(await connectorOutboundBody(CONNECTOR_PATHS.events, events, facts)).toEqual({
      events: [
        { kind: 'reply', prose: expected },
        { kind: 'turn-ended', lastAssistantMessage: expected },
        { kind: 'activity', text: TEXT }
      ]
    })
    expect(
      await connectorOutboundBody(
        CONNECTOR_ACTIONS_PATH,
        { verb: 'post', args: { text: TEXT } },
        facts
      )
    ).toEqual({ verb: 'post', args: { text: expected } })
    for (const path of [
      `${CONNECTOR_PATHS.bots}/b1/posts`,
      `${CONNECTOR_PATHS.bots}/b1/linear/comments`
    ]) {
      expect(await connectorOutboundBody(path, { text: TEXT }, facts)).toEqual({ text: expected })
    }
  })

  it('sends every item link as its words to a cloud that does not sign them', async () => {
    const facts = { cloudFeatures: new Set<string>(), known: only737 }
    expect(await connectorOutboundBody(CONNECTOR_PATHS.replies, { text: TEXT }, facts)).toEqual({
      text: 'See Header copy, Old and `[Code](item:737)`.'
    })
  })

  it('links nothing while the item numbers cannot be read', async () => {
    const facts = { cloudFeatures: SIGNS, known: async () => null }
    expect(await connectorOutboundBody(CONNECTOR_PATHS.replies, { text: TEXT }, facts)).toEqual({
      text: 'See Header copy, Old and `[Code](item:737)`.'
    })
  })

  it('applies to a command sent through the connector, before it leaves', async () => {
    const fake = new FakeConnectorCloud()
    const connector = new ConnectorCloud({
      userDataPath: join(tmpdir(), 'connector-item-links-no-such-profile'),
      origin: fake.origin,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a connector that never connects never uses its machine.
      machine: {} as ConnectorMachine,
      account: () => 'ada',
      isFenced: () => false,
      mintFor: (account) => fake.mintFor(account),
      fetchImpl: fake.fetch,
      botItemNumbers: only737
    })
    await connector.call(
      CONNECTOR_ACTIONS_PATH,
      { verb: 'post', args: { text: TEXT } },
      z.unknown()
    )
    // No hello yet, so no cloud that signs: every item link is its words.
    expect(fake.requestsTo(CONNECTOR_ACTIONS_PATH).map((request) => request.body)).toEqual([
      { verb: 'post', args: { text: 'See Header copy, Old and `[Code](item:737)`.' } }
    ])
  })
})
