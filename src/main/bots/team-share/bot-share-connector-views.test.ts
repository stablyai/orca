import { describe, expect, it } from 'vitest'
import type { GoogleStatusView } from '../../../shared/google/google-connect-types'
import { makeTestBot } from '../core/bot.test-fixture'
import { botShareGoogleStatus } from './bot-share-connector-views'

// Every value a teammate must not read says SECRET, including a field no view knows yet.
const FUTURE = { futureField: 'SECRET future field' }
const leaks = (view: unknown): boolean => JSON.stringify(view).includes('SECRET')

describe('a teammate’s view of the shared bot’s connectors', () => {
  it('reads Google accounts by label and which services work, never the owner’s app or project', () => {
    const view = botShareGoogleStatus(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: carries an unknown field on purpose.
      {
        client: {
          clientId: 'SECRET-client.apps.googleusercontent.com',
          projectId: 'SECRET-project',
          source: 'imported',
          savedAt: 5
        },
        clientKey: 'works',
        accounts: [
          {
            email: 'owner@example.com',
            status: 'connected',
            googleError: 'SECRET google words',
            reason: 'SECRET reason',
            services: [
              { service: 'gmail', state: 'ready' },
              {
                service: 'calendar',
                state: 'api-disabled',
                detail: 'SECRET detail',
                enableUrl: 'https://console.cloud.google.com/apis?project=SECRET-project'
              }
            ],
            connectedAt: 1,
            app: { clientId: 'SECRET-client', projectId: 'SECRET-project' },
            ...FUTURE
          }
        ],
        defaultAccount: 'owner@example.com',
        bots: [
          { id: 'bot-shared', name: 'Shared' },
          { id: 'bot-other', name: 'SECRET other bot' }
        ],
        ...FUTURE
      } as GoogleStatusView,
      makeTestBot({ id: 'bot-shared' })
    )
    expect(leaks(view)).toBe(false)
    expect(view.accounts).toEqual([
      {
        email: 'owner@example.com',
        status: 'connected',
        services: [
          { service: 'gmail', state: 'ready' },
          { service: 'calendar', state: 'api-disabled' }
        ],
        connectedAt: 1
      }
    ])
    expect(view.bots).toEqual([{ id: 'bot-shared', name: 'Shared' }])
  })
})
