import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { formatBotConnectors } from '../../../../shared/bots/bot-connectors-view'
import { ConnectorCloud } from '../../../connector-cloud/connector-cloud'
import { hostNeedsConnector } from '../../../connector-cloud/connector-connection-need'
import type { ConnectorMachine } from '../../../connector-cloud/connector-machine'
import type { RpcContext } from '../core'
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
        command: 'lark',
        label: 'Feishu / Lark',
        available: true,
        verbs: {
          find: { status: 'yes' },
          read: { status: 'partial', reason: 'group read needs permission' },
          post: { status: 'yes' }
        }
      }),
      matchesWakingTarget: () => false,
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
    expect(text).toContain('lark:cli_1:workspace  lark: Acme Corp')
    expect(text).toContain('imessage:gen_1:workspace  imessage: Owner DM')
  })
})
