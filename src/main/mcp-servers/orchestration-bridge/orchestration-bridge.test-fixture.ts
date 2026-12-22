// One Codex chat launched by the real launch part against a real bridge on a loopback port, with the
// runtime's own mail over an in-memory database. Only the person's answer is supplied by the test.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { makeTestBot } from '../../bots/bot.test-fixture'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import { codexStructuredLaunchPart } from '../../codex/structured/launch/codex-structured-launch-resolution'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import {
  DOCS_CHAT,
  RANGER_CHAT,
  setupBotMail
} from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { SessionMcpTools } from '../session-mcp-tools'
import { OrchestrationBridge } from './orchestration-bridge'
import type { SendOnceQuestion } from './orchestration-bridge-approval'

export const CHAT = '99999999-9999-4999-8999-999999999999'
export const OTHER_CHAT = '88888888-8888-4888-8888-888888888888'
export const QUE_CHAT = DOCS_CHAT
export const ADA_CHAT = RANGER_CHAT

export type Asked = {
  question: SendOnceQuestion
  signal: AbortSignal
  answer: (answer: 'allowed' | 'cancelled') => void
}

export type Endpoint = { url: string; token: string }

const RULES = [{ id: 'roblox', workspace: 'star-sengoku-roblox/*', allowBots: ['bot:Que'] }]

export function createBridgeFixture(home: { dir: string }) {
  const harness = createOrchestrationRpcHarness()
  const mail = setupBotMail(harness)
  // The mail fixture's sessions belong to these two ids; a third bot has none.
  vi.spyOn(mail.runtime.bots, 'list').mockReturnValue([
    makeTestBot({ id: 'docs', name: 'Que' }),
    makeTestBot({ id: 'ranger', name: 'Ada' }),
    makeTestBot({ id: 'sage', name: 'Sage' })
  ])
  vi.spyOn(mail.runtime.bots, 'roster').mockImplementation(async () =>
    mail.runtime.bots.list().map(({ id, name, agent, paused }) => ({
      id,
      name,
      agent,
      paused,
      linked: [],
      specialty: `${name} work`
    }))
  )
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bridge-')))
  home.dir = join(root, 'home')
  const codexHome = join(root, 'codex-home')
  const workspacesRoot = join(root, 'workspaces')
  const workspace = join(workspacesRoot, 'star-sengoku-roblox', 'alpha')
  const otherWorkspace = join(workspacesRoot, 'imbee', 'alpha')
  for (const dir of [home.dir, codexHome, workspace, otherWorkspace]) {
    mkdirSync(dir, { recursive: true })
  }
  const configFile = join(codexHome, 'config.toml')
  writeFileSync(configFile, 'model = "gpt-5-codex"\n')
  const policyFile = join(root, 'policy.json')
  const auditFile = join(root, 'data', 'audit.jsonl')
  const setPolicy = (enabled: boolean, rules: unknown = RULES): void =>
    writeFileSync(policyFile, JSON.stringify({ enabled, rules }))
  setPolicy(true)

  const records = new Map<string, AgentSessionRecord>()
  const setRecord = (sessionId: string, lease: Parameters<typeof agentSessionLeaseFixture>[0]) => {
    const record = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ ...lease, sessionId })),
      provider: 'codex',
      providerHandleChain: [],
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, codexHome)
    }
    records.set(sessionId, record)
    return record
  }
  for (const id of [CHAT, OTHER_CHAT, QUE_CHAT, ADA_CHAT]) {
    setRecord(id, { runtimeFence: 1 })
  }
  const host = {
    publishBackgroundTasks: () => {},
    deps: {
      adapter: {},
      store: {
        getRecord: (id: string) => records.get(id) ?? null,
        requireWritableRecord: (id: string) => records.get(id),
        getConversation: (id: string) => {
          const record = records.get(id)
          return record ? agentSessionConversationView(record) : null
        },
        listConversations: () => [...records.values()].map(agentSessionConversationView),
        listRecords: () => [...records.values()]
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller checks and routing read only the host's record store.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)

  const asked: Asked[] = []
  const bridge = new OrchestrationBridge({
    runtime: mail.runtime,
    policyFile,
    auditFile,
    workspacesRoot: () => workspacesRoot,
    ask: (question, signal) =>
      new Promise((answer) => {
        asked.push({ question, signal, answer })
      })
  })

  const launch = async (
    options: {
      cwd?: string
      readOnly?: 'look-around' | null
      args?: string[]
      sessionId?: string
      toolServers?: SessionMcpTools
    } = {}
  ) => {
    const record = records.get(options.sessionId ?? CHAT)!
    const environment = { CODEX_HOME: codexHome }
    return await codexStructuredLaunchPart({
      resolveLaunchArgs: () => options.args ?? [],
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
      orchestrationBridge: () => bridge
    })(
      {
        record,
        launchDirectory: async () => options.cwd ?? workspace,
        baseEnvironment: async () => environment,
        launchEnv: () => ({}),
        environment: async () => environment,
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => options.toolServers ?? SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        readOnly: options.readOnly ?? null,
        toolFree: false
      },
      {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'codex',
        providerHandle: null
      }
    )
  }

  return {
    ...mail,
    bridge,
    asked,
    launch,
    setPolicy,
    setRecord,
    workspace,
    otherWorkspace,
    configFile,
    rows: () => mail.db.db.prepare('SELECT * FROM messages ORDER BY sequence').all(),
    audit: () => {
      try {
        return readFileSync(auditFile, 'utf8')
      } catch {
        return ''
      }
    },
    auditFile,
    close: async () => {
      await bridge.dispose()
      setStructuredAgentSessionHost(null)
      harness.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  }
}

export function endpointOf(launched: { launch: { threadConfig?: unknown } }): Endpoint {
  const config = JSON.parse(JSON.stringify(launched.launch.threadConfig ?? {}))
  return {
    url: config['mcp_servers.orca_orchestration.url'],
    token: String(config['mcp_servers.orca_orchestration.http_headers']?.authorization).replace(
      'Bearer ',
      ''
    )
  }
}

export async function connect(at: Endpoint) {
  const headers = { authorization: `Bearer ${at.token}`, 'content-type': 'application/json' }
  let id = 0
  const post = (body: unknown, extra: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(at.url, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {})
    })
  const opened = await post({
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' }
  })
  const session = { 'mcp-session-id': opened.headers.get('mcp-session-id') ?? '' }
  const call = async (name: string, input: unknown, signal?: AbortSignal) => {
    id += 1
    const response = await post(
      { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: input } },
      session,
      signal
    )
    if (response.status !== 200) {
      return { status: response.status, isError: true, text: '' }
    }
    const { result } = JSON.parse(await response.text())
    return { status: 200, isError: result.isError === true, text: String(result.content[0].text) }
  }
  return { opened, call }
}
