import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./instance-credential-store', () => ({
  readItsaplanInstance: () => ({
    id: 'inst1',
    appUrl: 'https://app.example.com',
    apiUrl: 'https://api.example.com'
  }),
  readItsaplanApiKey: () => 'secret-key-k',
  getItsaplanCredentialError: () => undefined
}))

import { clearItsaplanProjectCaches, itsaplanGetProjectMetadata } from './itsaplan-project-queries'

function boardResponse(projectName: string): Response {
  return new Response(
    JSON.stringify({
      project: { id: 5, ref: 'team.K', key: 'K', name: projectName },
      columns: [],
      labels: [],
      assignees: []
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
}

afterEach(() => {
  setMainHttpClient(null)
  clearItsaplanProjectCaches()
})

describe('itsaplanGetProjectMetadata', () => {
  it('does not cache a board that resolves after the connection changed', async () => {
    let releaseOldBoard: () => void = () => {}
    const boards = ['old server', 'new server']
    setMainHttpClient({
      fetch: async () => {
        const name = boards.shift() ?? 'unexpected'
        if (name === 'old server') {
          await new Promise<void>((resolve) => {
            releaseOldBoard = resolve
          })
        }
        return boardResponse(name)
      },
      proxySession: () => null
    })

    const oldRead = itsaplanGetProjectMetadata({ projectRef: 'team.K' })
    await vi.waitFor(() => expect(boards).toEqual(['new server']))
    clearItsaplanProjectCaches()
    releaseOldBoard()
    await oldRead

    const next = await itsaplanGetProjectMetadata({ projectRef: 'team.K' })
    expect(next.project.name).toBe('new server')
  })
})
