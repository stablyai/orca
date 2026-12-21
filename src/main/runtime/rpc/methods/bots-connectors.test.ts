import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { formatBotConnectors } from '../../../../shared/bots/bot-connectors-view'
import { ORCA_CLOUD_LARK_CONNECTOR_FLAG } from '../../../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../../../shared/orca-profiles/orca-profiles'
import { ConnectorCloud } from '../../../connector-cloud/connector-cloud'
import { hostNeedsConnector } from '../../../connector-cloud/connector-connection-need'
import type { ConnectorMachine } from '../../../connector-cloud/connector-machine'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { RpcContext } from '../core'
import type * as connectorAct from './connector-act'
import { BOT_CONNECTORS_METHOD } from './bots-connectors'
import { registerLocalChatActions } from '../../../local-connectors/chat-actions'

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hostname: () => 'm4-air'
}))
const gh = vi.hoisted((): { error: Error } => ({
  error: Object.assign(new Error('Command failed: gh auth token'), {
    stderr: 'no oauth token found for github.com\n',
    code: 1
  })
}))
vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async () => {
    throw gh.error
  }
}))
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: { store: { getConversation: () => ({ location: { workspaceId: 'folder:ada' } }) } }
  })
}))
vi.mock('../../../google/google-connect-slot', () => ({ resolveGoogleConnect: async () => null }))
const acted = vi.hoisted((): { places: unknown } => ({ places: null }))
// Orca Cloud's places, when a test sets them; every other answer is the real one.
vi.mock('./connector-act', async (importOriginal) => {
  const real = await importOriginal<typeof connectorAct>()
  return {
    ...real,
    CONNECTOR_ACT_METHOD: {
      ...real.CONNECTOR_ACT_METHOD,
      handler: (...args: Parameters<typeof real.CONNECTOR_ACT_METHOD.handler>) =>
        args[0].verb === 'places' && acted.places
          ? Promise.resolve({ ok: true, result: acted.places })
          : real.CONNECTOR_ACT_METHOD.handler(...args)
    }
  }
})

async function connectorsText(
  servesWithoutWindow: boolean,
  account: string | null = 'owner',
  linked = true
): Promise<string> {
  const bots = [
    { name: 'Ada', folderWorkspaceId: 'ada', slack: null, linear: null, github: linked ? {} : null }
  ]
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-bot-connectors-'))
  onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }))
  const machine = {
    wantsConnection: () => hostNeedsConnector(bots, []),
    onHelloInputsChanged: () => {},
    seam: () => null
  }
  const cloud = new ConnectorCloud({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with no seam, reconciliation cannot start the poll client.
    machine: machine as unknown as ConnectorMachine,
    userDataPath,
    origin: 'https://example.test',
    account: () => account,
    isFenced: () => false,
    mintFor: () => {
      throw new Error('The workspace note should not require a cloud request')
    }
  })
  cloud.connect()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these runtime members.
  const context = {
    caller: { kind: 'desktop' },
    runtime: {
      bots: { assertEnabled: () => {}, enabled: () => true, list: () => bots },
      getConnectorCloud: () => cloud,
      lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
      linearStatus: async () => ({ connected: true }),
      servesWithoutWindow: () => servesWithoutWindow
    }
  } as unknown as RpcContext
  const view = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: 'chat-1' }, context)
  return formatBotConnectors(view)
}

async function gitHubLine(servesWithoutWindow: boolean): Promise<string | undefined> {
  return (await connectorsText(servesWithoutWindow)).split('\n')[0]
}

afterEach(() => {
  vi.useRealTimers()
})

describe('orca bot connectors', () => {
  it.each([
    {
      state: 'a signed-in host with no linked bots',
      account: 'owner',
      linked: false,
      note: 'No bot on this host is connected to Slack, Linear, or GitHub yet. Run `orca bot connectors --offer <slack|linear|github>` to link one.'
    },
    {
      state: 'a signed-out host',
      account: null,
      linked: false,
      note: "This computer isn't signed in to Orca Cloud: sign in to Orca Cloud on this computer, then try again."
    },
    {
      state: 'a linked bot waiting for a connection',
      account: 'owner',
      linked: true,
      note: "Orca isn't connected to Orca Cloud: sign in to Orca Cloud and connect a bot to Slack, Linear or GitHub, then try again."
    }
  ])('explains missing workspace refs on $state', async ({ account, linked, note }) => {
    expect((await connectorsText(false, account, linked)).split('\n').at(-1)).toBe(note)
  })

  it('names the computer gh is signed out on, unless it is the one with Orca open', async () => {
    expect(await gitHubLine(true)).toBe(
      'GitHub: `gh`, as your owner. gh is signed out on m4-air. Ask your owner to run `gh auth login` on m4-air.'
    )
    expect(await gitHubLine(false)).toBe(
      'GitHub: `gh`, as your owner. gh is signed out on this computer. Ask your owner to run `gh auth login` here.'
    )
  })

  it("doesn't call gh signed out when its read timed out", async () => {
    vi.useFakeTimers()
    vi.advanceTimersByTime(60_000)
    gh.error = Object.assign(new Error('Command failed: gh auth token'), {
      killed: true,
      signal: 'SIGTERM',
      stderr: ''
    })
    expect(await gitHubLine(false)).toBe(
      "GitHub: `gh`, as your owner. Orca couldn't read gh's sign-in on this computer; `gh auth status` shows it."
    )
  })

  it('merges local chat apps and workspaces even when Orca Cloud is signed out', async () => {
    const unregister = registerLocalChatActions({
      source: 'lark',
      places: async () => [{ source: 'lark', ref: 'lark:cli_1:workspace', label: 'Acme Corp' }],
      capabilities: async () => ({
        source: 'lark',
        tool: 'orca lark',
        actsAs: 'bot',
        available: true,
        verbs: ['find', 'read', 'post'],
        restrictions: ['read: group read needs permission']
      }),
      act: async () => ({ ok: true, result: {} })
    })
    onTestFinished(unregister)

    const bot = {
      id: 'b-local',
      name: 'Scout',
      folderWorkspaceId: 'ada',
      slack: null,
      linear: null,
      github: null,
      larkApps: [{ appId: 'cli_1', region: 'feishu' as const, tenantName: 'Acme Corp' }]
    }
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-bot-connectors-local-'))
    onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }))
    const machine = {
      wantsConnection: () => false,
      onHelloInputsChanged: () => {},
      seam: () => null
    }
    const cloud = new ConnectorCloud({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no seam, no network calls.
      machine: machine as unknown as ConnectorMachine,
      userDataPath,
      origin: 'https://example.test',
      account: () => null,
      isFenced: () => false,
      mintFor: () => {
        throw new Error('Should not mint when signed out')
      }
    })
    cloud.connect()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime fields are read.
    const context = {
      caller: { kind: 'desktop' },
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        getConnectorCloud: () => cloud,
        lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
        linearStatus: async () => ({ connected: false }),
        servesWithoutWindow: () => false,
        imessageHost: {
          ownerPlace: async () => ({
            source: 'imessage' as const,
            externalId: 'imessage:gen_1',
            label: 'Owner DM',
            lastUsedAt: 0
          })
        }
      }
    } as unknown as RpcContext

    const view = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: 'chat-1' }, context)
    const text = formatBotConnectors(view)
    expect(text).toContain('Feishu / Lark: `orca lark`, as Scout. Connected.')
    expect(text).toContain('Actions: find, read, post · read: group read needs permission')
    expect(text).toContain('iMessage: `orca bot post --to owner`, as your owner. Signed in.')
    expect(text).toContain('Other chat places (not for automations):')
    expect(text).toContain('lark:cli_1:workspace  lark: Acme Corp')
    expect(text).toContain('imessage:gen_1:workspace  imessage: Owner DM')
    expect(text.indexOf('Other chat places (not for automations):')).toBeLessThan(
      text.indexOf('lark:cli_1:workspace  lark: Acme Corp')
    )
  })

  it('reports Lark and Telegram as unavailable when their switches are off while keeping workspace refs', async () => {
    const identity = {
      userId: 'user_off',
      cloudProfileId: 'cloud_off',
      email: 'off@example.test',
      linkedAt: 1
    }
    const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }
    initializeActiveTeamProfile('/orca', profile)
    observeActiveTeamSession('/orca', profile.id, {
      accessToken: 'tok',
      refreshToken: 'ref',
      expiresAt: 2,
      identity,
      capabilities: { flags: { [ORCA_CLOUD_LARK_CONNECTOR_FLAG]: false }, refreshedAt: 1 }
    })
    const prevTg = process.env.ORCA_TELEGRAM_CONNECTOR
    process.env.ORCA_TELEGRAM_CONNECTOR = '0'
    onTestFinished(() => {
      observeActiveTeamSession('/orca', profile.id, undefined)
      if (prevTg === undefined) {
        delete process.env.ORCA_TELEGRAM_CONNECTOR
      } else {
        process.env.ORCA_TELEGRAM_CONNECTOR = prevTg
      }
    })

    const bot = {
      id: 'b-off',
      name: 'Scout',
      folderWorkspaceId: 'ada',
      slack: null,
      linear: null,
      github: null,
      larkApps: [{ appId: 'cli_1', region: 'feishu' as const, tenantName: 'Acme Corp' }],
      telegramBots: [{ telegramBotId: '8192', botUsername: 'scout_bot' }]
    }
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-bot-connectors-off-'))
    onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }))
    const machine = {
      wantsConnection: () => false,
      onHelloInputsChanged: () => {},
      seam: () => null
    }
    const cloud = new ConnectorCloud({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no seam, no network calls.
      machine: machine as unknown as ConnectorMachine,
      userDataPath,
      origin: 'https://example.test',
      account: () => null,
      isFenced: () => false,
      mintFor: () => {
        throw new Error('Should not mint when signed out')
      }
    })
    cloud.connect()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime fields are read.
    const context = {
      caller: { kind: 'desktop' },
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        getConnectorCloud: () => cloud,
        lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
        linearStatus: async () => ({ connected: false }),
        servesWithoutWindow: () => false
      }
    } as unknown as RpcContext

    const text = formatBotConnectors(
      await BOT_CONNECTORS_METHOD.handler({ callerSessionId: 'chat-1' }, context)
    )
    expect(text).toContain(
      'Feishu / Lark: `orca bot reply`, as Scout. Not connected. Feishu / Lark is turned off for this account.'
    )
    expect(text).toContain(
      'Telegram: `orca bot reply`, as Scout. Not connected. Telegram is turned off on this host.'
    )
    expect(text).toContain('Other chat places (not for automations):')
    expect(text).toContain('lark:cli_1:workspace  lark: Acme Corp')
    expect(text).toContain('telegram:8192:workspace  telegram: @scout_bot')
  })

  it("lists only a limited bot's own GitHub places beside the local chat places", async () => {
    acted.places = {
      workspaces: [
        {
          source: 'github',
          ref: 'github:42:workspace',
          label: 'acme',
          places: [
            { ref: 'github:42:777', label: 'acme/web' },
            { ref: 'github:42:888', label: 'acme/api' }
          ]
        }
      ]
    }
    onTestFinished(() => {
      acted.places = null
    })
    const bot = {
      id: 'b-limited',
      name: 'Scout',
      folderWorkspaceId: 'ada',
      slack: null,
      linear: null,
      github: { repos: [{ fullName: 'acme/web' }] },
      larkApps: [{ appId: 'cli_1', region: 'feishu' as const, tenantName: 'Acme Corp' }]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime fields are read.
    const context = {
      caller: { kind: 'desktop' },
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        getConnectorCloud: () => null,
        lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
        linearStatus: async () => ({ connected: false }),
        servesWithoutWindow: () => false
      }
    } as unknown as RpcContext

    const view = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: 'chat-1' }, context)
    expect(view.workspaces.find((entry) => entry.source === 'github')?.places).toEqual([
      { ref: 'github:42:777', label: 'acme/web' }
    ])
    expect(view.workspaces.map((entry) => entry.ref)).toContain('lark:cli_1:workspace')
    expect(view.services.find((entry) => entry.source === 'github')?.detail).toContain(
      'Only these repositories: acme/web.'
    )
  })
})
