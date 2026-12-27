import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConnectorEvent } from '../../shared/connectors/connector-cloud-contract'
import { ConnectorTurnEndFile } from './connector-turn-outbox-file'

type TurnEnded = Extract<ConnectorEvent, { kind: 'turn-ended' }>

describe('ConnectorTurnEndFile persistence', () => {
  const directories: string[] = []

  afterEach(async () => {
    await ConnectorTurnEndFile.settled()
    for (const dir of directories.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists turnFor and answerDeliveryId across reloads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-turn-outbox-'))
    directories.push(dir)
    const path = join(dir, 'turn-ends.json')
    const event: TurnEnded = {
      kind: 'turn-ended',
      conversation: { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' },
      paneKey: 'chat:1',
      turnId: 7,
      at: 1_700_000_000_000,
      stopReason: 'success',
      lastAssistantMessage: 'done',
      origin: 'delivery',
      turnFor: 'owner',
      answerDeliveryId: 'delivery-42'
    }

    const writer = new ConnectorTurnEndFile(path, 'acct-1')
    writer.save([event])
    await ConnectorTurnEndFile.settled()

    const reader = new ConnectorTurnEndFile(path, 'acct-1')
    expect(reader.read()).toEqual([event])
  })

  it('keeps a waiting Teams answer out of the list an older Orca reads whole, and its place in the queue', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-turn-outbox-'))
    directories.push(dir)
    const path = join(dir, 'turn-ends.json')
    const ended = (source: 'slack' | 'teams', turnId: number): TurnEnded => ({
      kind: 'turn-ended',
      conversation: { source, externalId: 'x' },
      paneKey: `chat:${turnId}`,
      turnId,
      at: turnId,
      stopReason: 'success'
    })
    const queue = [ended('teams', 1), ended('slack', 2), ended('slack', 3), ended('teams', 4)]
    new ConnectorTurnEndFile(path, 'acct-1').save(queue)
    await ConnectorTurnEndFile.settled()
    expect(JSON.parse(readFileSync(path, 'utf8')).turnEnds).toEqual([queue[1], queue[2]])
    expect(new ConnectorTurnEndFile(path, 'acct-1').read()).toEqual(queue)
  })
})
