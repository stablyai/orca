import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  admit,
  asked,
  installReplyMatrix,
  openJournal
} from '../external-conversations/connector-reply-matrix.test-fixture'
import { DingTalkInbox } from './dingtalk-inbox'
import { DingTalkOpenApi } from './dingtalk-openapi'
import { sendDingTalkReplies, splitDingTalkMarkdown } from './dingtalk-replies'

installReplyMatrix()

it('retains safe failures and resumes a multipart reply without replaying an uncertain POST', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-dingtalk-replies-'))
  const id = '2fd0fdb0-10b6-455d-bca3-d6c17c7cce38'
  const account = `dingtalk:${id}`
  const key = { account, deliveryId: 'reply' }
  const prose = `${'a'.repeat(3999)}🙂 end`
  let { db, journal } = openJournal()
  let inbox = new DingTalkInbox(root)
  const postTexts: string[] = []
  let tokenCalls = 0
  let phase: 'offline' | 'unauthorized' | 'ambiguous' = 'offline'
  const api = new DingTalkOpenApi(
    { clientId: 'key', clientSecret: 'secret' },
    async (url, init) => {
      if (String(url).endsWith('/accessToken')) {
        tokenCalls++
        if (phase === 'offline') {
          throw new Error('offline')
        }
        return Response.json({ accessToken: 'token', expireIn: 3600 })
      }
      const { msgParam } = JSON.parse(String(init?.body))
      postTexts.push(JSON.parse(msgParam).text)
      if (phase === 'unauthorized' && postTexts.length === 1) {
        return new Response(null, { status: 401 })
      }
      if (postTexts.length === 3) {
        return new Response(null, { status: 403 })
      }
      if (postTexts.length === 4) {
        return new Response(null, { status: 403 })
      }
      if (phase === 'ambiguous') {
        throw new Error('socket broke after POST')
      }
      return Response.json({ processQueryKey: 'accepted' })
    }
  )
  const send = () =>
    sendDingTalkReplies(
      { inbox, id, api, signal: new AbortController().signal, changed: () => {} },
      'owner',
      journal,
      account
    )
  const reopen = () => {
    db.close()
    ;({ db, journal } = openJournal())
    inbox = new DingTalkInbox(root)
  }
  try {
    await inbox.change(() => ({
      version: 1,
      botId: 'bot',
      connectionId: id,
      sealedCredentials: 'sealed',
      pending: [],
      recent: []
    }))
    admit(db, 'reply-message', {
      ...asked('reply'),
      connectorDelivery: { ...key, conversation: { source: 'dingtalk', externalId: id } }
    })
    await journal.fillOutcomes([
      { ...key, outcome: 'answered', answerDeliveryId: 'reply', turnItemId: 'turn', prose }
    ])
    await expect(send()).rejects.toThrow('offline')
    expect(postTexts).toEqual([])
    expect((await inbox.read())?.replyProgress).toBeUndefined()
    expect(await journal.readOwed(account, null, 10)).toHaveLength(1)

    phase = 'unauthorized'
    await expect(send()).rejects.toThrow('dingtalk_http_403')
    expect(tokenCalls).toBe(4)
    expect((await inbox.read())?.replyProgress).toEqual({
      deliveryId: 'reply',
      nextPart: 1,
      sending: false
    })
    expect(await journal.readOwed(account, null, 10)).toHaveLength(1)

    reopen()
    phase = 'ambiguous'
    await expect(send()).rejects.toThrow('socket broke after POST')
    expect(postTexts).toEqual(['a'.repeat(3999), 'a'.repeat(3999), '🙂 end', '🙂 end', '🙂 end'])
    expect(await journal.readOwed(account, null, 10)).toHaveLength(1)
    reopen()
    await send()
    expect(postTexts).toHaveLength(5)
    expect(await journal.readOwed(account, null, 10)).toEqual([])
    expect((await inbox.read())?.replyNeedsReview).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps a surrogate pair whole at the markdown boundary', () => {
  const before = 'a'.repeat(3999)
  expect(splitDingTalkMarkdown(`${before}🙂 end`)).toEqual([before, '🙂 end'])
})
