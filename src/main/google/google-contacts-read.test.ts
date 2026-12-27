import { describe, expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { findContacts } from './google-contacts-read'

function fakeApi(respond: (url: string) => unknown): GoogleApi {
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  return {
    email: 'reader@example.com',
    find: unexpected,
    send: unexpected,
    bytes: unexpected,
    get: async (_service, url, read) => {
      const value = read(respond(url))
      if (value === null) {
        throw new Error('Unexpected People API response shape')
      }
      return value
    }
  }
}

describe('findContacts', () => {
  it('rethrows the original error when all three contact sources fail with the same reason', async () => {
    const denied = new GoogleToolError(
      'Google access for this was not allowed. Ask your owner to reconnect it in Orca and allow it.',
      403
    )
    const api = fakeApi(() => {
      throw denied
    })

    await expect(findContacts(api, 'Sam Lee')).rejects.toBe(denied)
  })

  it('throws a deduplicated GoogleToolError when all three contact sources fail with mixed reasons', async () => {
    const api = fakeApi((url) => {
      if (url.includes('searchDirectoryPeople')) {
        throw new GoogleToolError('Google access for this was not allowed.', 403)
      }
      throw new GoogleToolError("Couldn't reach Google. Try again in a moment.")
    })

    await expect(findContacts(api, 'Sam Lee')).rejects.toMatchObject({
      name: 'GoogleToolError',
      message:
        "Couldn't reach Google. Try again in a moment. Google access for this was not allowed."
    })
  })

  it('keeps partial results and skipped notice when only the directory source fails', async () => {
    const api = fakeApi((url) => {
      if (url.includes('searchDirectoryPeople')) {
        throw new GoogleToolError('Google access for this was not allowed.', 403)
      }
      if (url.includes('people:searchContacts') && url.includes('query=Sam')) {
        return {
          results: [
            {
              person: {
                names: [{ displayName: 'Sam Lee' }],
                emailAddresses: [{ value: 'sam@example.com' }]
              }
            }
          ]
        }
      }
      return { results: [] }
    })

    const view = await findContacts(api, 'Sam')
    expect(view.people).toEqual([
      { name: 'Sam Lee', emails: ['sam@example.com'], source: 'contacts' }
    ])
    expect(view.skipped).toEqual([
      { source: 'directory', reason: 'Google access for this was not allowed.' }
    ])
  })
})
