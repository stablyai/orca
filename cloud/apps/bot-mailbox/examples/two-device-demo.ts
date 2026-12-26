import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { revoke } from '../src/enrollment.js'
import { Store, dataFile } from '../src/store.js'
import type { Message, Publication, Receipt } from '../src/types.js'
import { start } from './client.js'
import fixtures from '../fixtures/protocol-v1.json' with { type: 'json' }

const file = dataFile(mkdtempSync(join(tmpdir(), 'orca-demo-')))
const app = await start(new Store(file), { maxHops: 2, maxVisits: 2 })
const admin = new Store(file)
try {
  const a = await app.join('A')
  const b = await app.join('B')
  const { publications } = await app.call<{ publications: Publication[] }>('directory', a.token)
  assert.equal(publications.length, 2)
  assert.equal(publications[0]!.displayName, publications[1]!.displayName)
  assert.notEqual(publications[0]!.publicationId, publications[1]!.publicationId)
  console.log('Two enrolled devices found distinct same-name publications')
  const ids = { pubA: a.pub, pubB: b.pub }
  function message(f: typeof fixtures.question) {
    return {
      ...f.request,
      sourcePublicationId: ids[f.request.sourcePublicationId as keyof typeof ids],
      targetPublicationId: ids[f.request.targetPublicationId as keyof typeof ids]
    }
  }
  const root = await app.call<Receipt>('messages', a.token, message(fixtures.question))
  assert.equal(root.hop, 0)
  const { messages } = await app.call<{ messages: Message[] }>('inbox', b.token)
  assert.equal(messages.length, 1)
  assert.equal(messages[0]!.serverSeq, root.serverSeq)
  await app.call('ack', b.token, { serverSeq: root.serverSeq })
  const answer = await app.call<Receipt>('messages', b.token, message(fixtures.answer))
  assert.equal(answer.hop, 1)
  assert.equal(
    (await app.call<{ messages: Message[] }>('inbox', a.token)).messages[0]!.kind,
    'answer'
  )
  console.log('Offline queue → poll → ACK → answer, hop 0 → 1')
  const follow = await app.call<Receipt>('messages', b.token, message(fixtures.chained_question))
  assert.equal(follow.hop, 1)
  const decline = await app.call<Receipt>('messages', a.token, message(fixtures.decline))
  assert.equal(decline.hop, 2)
  const next = { ...message(fixtures.chained_question), messageId: 'q3', parentMessageId: 'd2' }
  assert.deepEqual(await (await app.request('messages', b.token, next)).json(), {
    error: 'hop_limit'
  })
  console.log('Explicit @ follow-up → decline, hop 1 → 2, hop 3 rejected')
  await app.call(fixtures.chain_stop.path.slice(4), b.token, {})
  const stopped = await app.call<{ messages: Message[]; stoppedChains: { rootChainId: string }[] }>(
    'inbox',
    a.token
  )
  assert.equal(stopped.messages.length, 0)
  assert.equal(stopped.stoppedChains[0]!.rootChainId, 'root1')
  assert.deepEqual(await (await app.request('messages', b.token, next)).json(), {
    error: 'chain_stopped'
  })
  revoke(admin, b.deviceId)
  assert.equal((await app.request('inbox', b.token)).status, 401)
  assert.equal(
    (
      await app.request('messages', a.token, {
        ...message(fixtures.question),
        messageId: 'fresh',
        rootChainId: 'fresh'
      })
    ).status,
    403
  )
  console.log('Participant stop froze pending mail, revocation blocked polling and delivery')
} finally {
  admin.db.close()
  await app.close()
}
