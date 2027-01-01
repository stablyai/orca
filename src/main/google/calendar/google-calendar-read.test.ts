import { describe, expect, it } from 'vitest'
import type { GoogleApi } from '../google-api-client'
import { pickCalendar } from './google-calendar-read'

function apiWithCalendars(entries: { id: string; summary: string }[]): GoogleApi {
  const unused = (): never => {
    throw new Error('unexpected Google call')
  }
  return {
    email: 'ada@acme.dev',
    get: async (_service, _url, read) => {
      const page = read({ items: entries })
      if (page === null) {
        throw new Error('unexpected calendar list')
      }
      return page
    },
    find: async () => null,
    send: unused,
    bytes: unused
  }
}

describe('pickCalendar', () => {
  it('finds a calendar named with Turkish casing or curly quotes', async () => {
    const api = apiWithCalendars([
      { id: 'c1', summary: 'İş Takvimi' },
      { id: 'c2', summary: 'Bob’s plans' }
    ])
    expect((await pickCalendar(api, 'iş takvimi')).id).toBe('c1')
    expect((await pickCalendar(api, "bob's plans")).id).toBe('c2')
  })
})
