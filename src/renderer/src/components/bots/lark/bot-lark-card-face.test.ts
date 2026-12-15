import { describe, expect, it } from 'vitest'
import type { BotLarkApp } from '../../../../../shared/bot-types'
import { botConnectorEntries } from '../../../../../shared/bots/bot-connector-entries'
import { botConnectorEntries as desktopBotConnectorEntries } from '../bot-connector-entries'
import { localConnectorAvailable } from '../bot-connectors'
import { larkCardFace } from './bot-lark-card-face'

const APP: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu',
  botName: 'Scout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin'
}

describe('larkCardFace', () => {
  it('distinguishes connected, reconnecting, pending-admin, failed, disconnected, and pairing-needed states', () => {
    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'connected',
              groupMsgStatus: 'active'
            }
          ]
        }
      })
    ).toMatchObject({ kind: 'connected', status: null, description: 'installed by Maya Lin' })

    // Initial first-connect handshake must not flash Reconnecting…
    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'connecting',
              groupMsgStatus: 'active'
            }
          ]
        }
      })
    ).toMatchObject({ kind: 'connected', status: null })

    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'reconnecting',
              groupMsgStatus: 'active'
            }
          ]
        }
      })
    ).toMatchObject({ kind: 'reconnecting', status: { label: 'Reconnecting…', tone: 'neutral' } })

    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'connected',
              groupMsgStatus: 'pending_admin',
              appEnabled: true
            }
          ]
        }
      })
    ).toMatchObject({
      kind: 'pending-admin',
      status: null
    })

    // Unapproved group-read stays quiet only when enablement is confirmed; unknown/disabled keeps warning + Needs you.
    const testBot = {
      id: 'bot-scout',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'ws-scout',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      linear: null,
      github: null,
      larkApps: [APP],
      chatSessionId: null,
      createdAt: 0,
      updatedAt: 0
    } as const
    const entriesFor = (appEnabled?: boolean) =>
      desktopBotConnectorEntries(
        { ...testBot, members: [], larkApps: [APP] },
        {
          slack: { status: 'loading' },
          linear: { status: 'loading' },
          lark: {
            status: 'ready',
            lark: {
              apps: [
                {
                  ...APP,
                  botId: 'bot-scout',
                  wsState: 'connected',
                  groupMsgStatus: 'pending_admin',
                  ...(appEnabled !== undefined ? { appEnabled } : {})
                }
              ]
            }
          },
          github: { status: 'off' },
          google: { status: 'loading' },
          composio: { status: null, connections: null, error: null },
          tools: { status: 'loading' }
        }
      )
    expect(entriesFor(true).find((entry) => entry.kind === 'lark')?.needsOwner).toBe(false)

    const unknownEnableFace = larkCardFace(APP, {
      status: 'ready',
      lark: {
        apps: [
          { ...APP, botId: 'bot-scout', wsState: 'connected', groupMsgStatus: 'pending_admin' }
        ]
      }
    })
    expect(unknownEnableFace).toMatchObject({
      kind: 'pending-enable',
      status: { label: 'App not enabled', tone: 'attention' }
    })
    expect(entriesFor(undefined).find((entry) => entry.kind === 'lark')?.needsOwner).toBe(true)

    const notEnabledFace = larkCardFace(APP, {
      status: 'ready',
      lark: {
        apps: [
          {
            ...APP,
            botId: 'bot-scout',
            wsState: 'connected',
            groupMsgStatus: 'pending_admin',
            appEnabled: false
          }
        ]
      }
    })
    expect(notEnabledFace).toMatchObject({
      kind: 'pending-enable',
      status: { label: 'App not enabled', tone: 'attention' }
    })
    expect(notEnabledFace.status?.listOnly).toBeUndefined()
    expect(entriesFor(false).find((entry) => entry.kind === 'lark')?.needsOwner).toBe(true)

    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'failed',
              wsFailureReason: 'auth_error',
              groupMsgStatus: 'pending_admin'
            }
          ]
        }
      })
    ).toMatchObject({ kind: 'auth-error', status: { label: 'Disconnected', tone: 'attention' } })

    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'failed',
              wsFailureReason: 'other',
              groupMsgStatus: 'active'
            }
          ]
        }
      })
    ).toMatchObject({
      kind: 'failed-retrying',
      status: { label: 'Disconnected, retrying', tone: 'neutral' }
    })

    // An offline unpaired Lark app still shows Disconnected over the pair code.
    expect(
      larkCardFace(
        { ...APP, ownerOpenId: undefined },
        {
          status: 'ready',
          lark: {
            apps: [
              {
                ...APP,
                ownerOpenId: undefined,
                botId: 'bot-scout',
                wsState: 'disconnected',
                pairingCode: '482913'
              }
            ]
          }
        }
      )
    ).toMatchObject({ kind: 'disconnected', status: { label: 'Disconnected', tone: 'attention' } })

    expect(
      larkCardFace(
        { ...APP, ownerOpenId: undefined },
        {
          status: 'ready',
          lark: {
            apps: [
              {
                ...APP,
                ownerOpenId: undefined,
                botId: 'bot-scout',
                wsState: 'connected',
                pairingCode: '482913'
              }
            ]
          }
        }
      )
    ).toMatchObject({ kind: 'pairing-needed', status: { tone: 'attention' } })
  })

  it('shows the unpublished-version state before asking for pairing', () => {
    // An app whose version is not released cannot receive the DM that pairing waits for.
    const unpublished = larkCardFace(
      { ...APP, ownerOpenId: undefined },
      {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              ownerOpenId: undefined,
              botId: 'bot-scout',
              wsState: 'connected',
              groupMode: 'mention_only',
              groupMsgStatus: 'not_requested',
              appEnabled: false,
              pairingCode: '482913'
            }
          ]
        }
      }
    )
    expect(unpublished).toMatchObject({
      kind: 'pending-enable',
      status: { label: 'App not enabled', tone: 'attention' }
    })

    // Once the version is published the pairing guidance comes back.
    expect(
      larkCardFace(
        { ...APP, ownerOpenId: undefined },
        {
          status: 'ready',
          lark: {
            apps: [
              {
                ...APP,
                ownerOpenId: undefined,
                botId: 'bot-scout',
                wsState: 'connected',
                groupMode: 'mention_only',
                groupMsgStatus: 'not_requested',
                pairingCode: '482913'
              }
            ]
          }
        }
      )
    ).toMatchObject({ kind: 'pairing-needed' })
  })

  it('does not repeat botName in connector title and description when tenantName and ownerName are absent', () => {
    const nameless: BotLarkApp = {
      appId: 'cli_a1b2c3d4e5f60009',
      region: 'lark',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_ada'
    }
    const entries = botConnectorEntries(
      {
        slack: null,
        linear: null,
        github: null,
        members: [],
        larkApps: [nameless]
      },
      {
        slack: () => ({ workspace: null, needsOwner: false, updateNeeded: false }),
        linearNeedsOwner: () => false,
        larkNeedsOwner: () => false,
        github: { installations: [], needsOwner: false },
        google: null,
        composio: { key: undefined, added: false, unread: false, connections: [] },
        tools: null,
        words: {
          webhooks: 'Webhooks',
          viaComposio: 'via Composio',
          composioApps: 'Composio apps',
          titleSeparator: ' · '
        }
      }
    )
    const larkEntry = entries.find((entry) => entry.kind === 'lark')
    expect(larkEntry?.title).toEqual({ service: 'Lark', name: null })

    const face = larkCardFace(nameless, {
      status: 'ready',
      lark: {
        apps: [{ ...nameless, botId: 'bot-scout', wsState: 'connected', groupMsgStatus: 'active' }]
      }
    })
    expect(face.description).toBe('Scout')
  })

  it('distinguishes startup credential/host failures from off and older-host errors', () => {
    expect(larkCardFace(APP, { status: 'failed', error: 'credentials_unreadable' })).toMatchObject({
      kind: 'credentials-unreadable',
      status: { label: 'Couldn’t read credentials', tone: 'attention' }
    })

    expect(larkCardFace(APP, { status: 'failed', error: 'host_start_failed' })).toMatchObject({
      kind: 'host-start-failed',
      status: { label: 'Failed to start', tone: 'attention' }
    })

    // Older remote hosts sending off or generic failures keep the plain disconnected face.
    expect(larkCardFace(APP, { status: 'off' })).toMatchObject({
      kind: 'disconnected',
      status: { label: 'Disconnected', tone: 'attention' }
    })
    expect(larkCardFace(APP, { status: 'failed', error: 'failed' })).toMatchObject({
      kind: 'disconnected',
      status: { label: 'Disconnected', tone: 'attention' }
    })
  })

  it('offers local connectors in Add apps only when ready or reporting a local startup failure (B2)', () => {
    expect(localConnectorAvailable({ status: 'ready' })).toBe(true)
    expect(localConnectorAvailable({ status: 'failed', error: 'credentials_unreadable' })).toBe(
      true
    )
    expect(localConnectorAvailable({ status: 'failed', error: 'host_start_failed' })).toBe(true)
    // Older remote hosts or generic RPC errors must remain hidden instead of offering unavailable connectors.
    expect(localConnectorAvailable({ status: 'failed', error: 'failed' })).toBe(false)
    expect(localConnectorAvailable({ status: 'off' })).toBe(false)
    expect(localConnectorAvailable({ status: 'loading' })).toBe(false)
  })
})
