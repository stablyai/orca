import { expect, it } from 'vitest'
import { z } from 'zod'
import type { GoogleApi } from './google-api-client'
import { modifyGmail } from './google-gmail-write'

it('adds and removes custom labels whose names match Object properties', async () => {
  const labels = [{ id: 'Label_1', name: 'constructor', type: 'user' }]
  const applied = new Set<string>()
  const api: GoogleApi = {
    email: 'reader@example.com',
    find: async () => null,
    bytes: async () => {
      throw new Error('Unexpected download')
    },
    get: async (_service, _url, read) => {
      const answer = read({ labels })
      if (answer === null) {
        throw new Error('Unreadable labels')
      }
      return answer
    },
    send: async (_service, write, read) => {
      const body: unknown = JSON.parse(JSON.stringify(write.json))
      let response: unknown = null
      if (write.url.endsWith('/labels')) {
        const { name } = z.object({ name: z.string() }).parse(body)
        const label = { id: 'Label_2', name, type: 'user' }
        labels.push(label)
        response = label
      } else {
        const change = z
          .object({ addLabelIds: z.array(z.string()), removeLabelIds: z.array(z.string()) })
          .parse(body)
        for (const id of [...change.addLabelIds, ...change.removeLabelIds]) {
          if (id !== 'INBOX' && !labels.some((label) => label.id === id)) {
            throw new Error(`Unknown label id: ${id}`)
          }
        }
        change.addLabelIds.forEach((id) => applied.add(id))
        change.removeLabelIds.forEach((id) => applied.delete(id))
      }
      const answer = read(response)
      if (answer === null) {
        throw new Error('Unreadable modification response')
      }
      return answer
    }
  }
  const result = await modifyGmail(api, {
    refs: ['gmail:msg:abcdef'],
    add: ['constructor', '__proto__', 'Inbox'],
    remove: []
  })
  expect(result.created).toEqual(['__proto__'])
  expect([...applied]).toEqual(['Label_1', 'Label_2', 'INBOX'])
  await modifyGmail(api, {
    refs: ['gmail:msg:abcdef'],
    add: [],
    remove: ['constructor', '__proto__']
  })
  expect([...applied]).toEqual(['INBOX'])
  expect(labels.map((label) => label.name)).toEqual(['constructor', '__proto__'])
})
