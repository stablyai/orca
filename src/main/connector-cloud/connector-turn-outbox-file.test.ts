import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

  it('reads older files saved without turnFor or answerDeliveryId', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-turn-outbox-old-'))
    directories.push(dir)
    const path = join(dir, 'turn-ends.json')
    const legacy = {
      kind: 'turn-ended',
      conversation: { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' },
      paneKey: 'chat:1',
      turnId: 7,
      at: 1_700_000_000_000,
      stopReason: 'success',
      lastAssistantMessage: 'done',
      origin: 'delivery'
    }
    writeFileSync(path, JSON.stringify({ account: 'acct-1', turnEnds: [legacy] }))

    const reader = new ConnectorTurnEndFile(path, 'acct-1')
    const loaded = reader.read()
    expect(loaded).toEqual([legacy])
    expect(loaded[0]).not.toHaveProperty('turnFor')
    expect(loaded[0]).not.toHaveProperty('answerDeliveryId')
  })
})
