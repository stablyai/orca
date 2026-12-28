import { describe, expect, it } from 'vitest'
import type { GoogleStatusView } from '../../../shared/google/google-connect-types'
import { makeTestBot } from '../core/bot.test-fixture'
import { botToolAppsOf } from '#shared/bots/connectors/bot-connector-entries'
import type { BotOwnTool } from '#shared/bot-tools'
import { botShareGoogleStatus, botShareTools } from './bot-share-connector-views'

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

// The host withholds a shared bot's addresses, so its apps are known by name there and only there.
describe('the apps a bot has as tools', () => {
  const appsOf = (own: BotOwnTool[]) =>
    botToolAppsOf(own, {}).map(({ tool, app }) => [tool.name, app?.id ?? null])
  const sharedAppsOf = (own: BotOwnTool[]) =>
    appsOf(botShareTools({ agent: 'claude', own, inherited: [] }).own)
  const notion = { name: 'notion', detail: 'https://mcp.notion.com/mcp', remote: true }

  it('knows an added app on a shared bot', () => {
    expect(sharedAppsOf([notion])).toEqual([['notion', 'notion']])
  })

  it('knows one Orca signs in to itself, which isn’t `remote`', () => {
    const signedIn: BotOwnTool = {
      ...notion,
      remote: false,
      signIn: { state: 'signed-in', limited: false }
    }
    expect(sharedAppsOf([signedIn])).toEqual([['notion', 'notion']])
  })

  it('never takes a shared command for an app of its name', () => {
    const command = { name: 'notion', detail: 'npx notion-notes', remote: false }
    expect(sharedAppsOf([command])).toEqual([])
  })

  it('goes by the address alone on a bot of one’s own', () => {
    const elsewhere = { ...notion, detail: 'https://notion-proxy.example.com/mcp' }
    expect(appsOf([elsewhere])).toEqual([['notion', null]])
    expect(appsOf([{ ...notion, name: 'work-notes' }])).toEqual([['work-notes', 'notion']])
  })
})
