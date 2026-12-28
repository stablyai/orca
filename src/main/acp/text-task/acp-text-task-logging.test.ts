import type * as fsPromises from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agyCredentialPresence } from '../../antigravity/login/agy-credential-presence'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { antigravityHostAccountHome } from '../../antigravity/acp/antigravity-host-acp'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  captureProductionLogs,
  expectWrite
} from '../../native-chat/agent-session-wire/host/structured-agent-session-log-capture.test-support'
import {
  expectNoMarkers,
  MARKERS
} from '../../text-generation/failures/failure-log-containment.test-support'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpAgentExitedError } from '../transport/acp-errors'
import { AcpTextTasks } from './acp-text-task'
import { cleanupAcpTextTaskProtocol } from './acp-text-task-policy'

vi.mock('../../antigravity/login/agy-credential-presence', () => ({
  agyCredentialPresence: vi.fn()
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return { ...actual, default: actual, rm: vi.fn(actual.rm) }
})

const { rm: realRm } = await vi.importActual<typeof fsPromises>('node:fs/promises')
const SESSION = '0f0e0d0c-0b0a-4909-8807-060504030201'
const folders: string[] = []
const namingFolders: string[] = []

beforeEach(() => {
  vi.mocked(agyCredentialPresence).mockResolvedValue('present')
  // Only the naming helper's own temp folder refuses removal; its error names the path.
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (String(path).includes('orca-chat-name-')) {
      namingFolders.push(String(path))
      throw Object.assign(
        new Error(`EACCES: permission denied, rmdir '${String(path)}/${MARKERS.path}'`),
        { code: 'EACCES', path: `${String(path)}/${MARKERS.path}` }
      )
    }
    return realRm(path, options)
  })
})
afterEach(async () => {
  await Promise.all(
    [...folders.splice(0), ...namingFolders.splice(0)].map((dir) =>
      realRm(dir, { recursive: true, force: true })
    )
  )
  vi.clearAllMocks()
})

function agentExitedError(): AcpAgentExitedError {
  const stderr = `agent stderr ${MARKERS.stderr}`
  return new AcpAgentExitedError(stderr, stderr)
}

async function nameChatWithStuckFolder(logger: StructuredAgentSessionLogger) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-naming-log-data-'))
  const user = await mkdtemp(join(tmpdir(), 'orca-naming-log-user-'))
  folders.push(dataDirectory, user)
  const children: FakeAcpChild[] = []
  const tasks = new AcpTextTasks({
    spec: ANTIGRAVITY_LAUNCH_SPEC,
    dataDirectory,
    logger,
    textTaskLaunch: {
      resolveEnvironment: async () => ({ HOME: user, USERPROFILE: user, PATH: '' }),
      resolveCommand: () => join(user, 'bin', 'agy'),
      resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'oauth-personal' } }),
      // Keep the host's own agy environment out of the launch.
      inheritedEnv: {},
      dataDirectory
    },
    connect: (launch, options) => {
      const child = new FakeAcpChild(launch, options)
      const { agent } = child
      agent.on('initialize', (frame) =>
        agent.reply(frame, { protocolVersion: ACP_PROTOCOL_VERSION, agentCapabilities: {} })
      )
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION }))
      agent.on('session/set_config_option', (frame) => agent.reply(frame, { configOptions: [] }))
      agent.on('session/prompt', (frame) => {
        agent.notify('session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Fix the login bug' }
          }
        })
        agent.reply(frame, { stopReason: 'end_turn' })
      })
      children.push(child)
      return child
    }
  })
  const title = await tasks.generate({
    agent: 'antigravity',
    accountHome: antigravityHostAccountHome(user),
    prompt: `Name this chat: ${MARKERS.msg}`
  })
  return { title, children }
}

describe('naming helper cleanup logs', () => {
  it('both cleanup failures reach the production logger as fixed records', async () => {
    const capture = captureProductionLogs()
    try {
      const { title, children } = await nameChatWithStuckFolder(capture.logger)
      await expect(
        cleanupAcpTextTaskProtocol(() => Promise.reject(agentExitedError()), capture.logger)
      ).resolves.toBeUndefined()

      expect(title).toBe('Fix the login bug')
      expect(children[0]?.exited).toBe(true)
      const agentSessionCalls = capture.calls.filter(({ args }) =>
        String(args[0]).startsWith('[agent-session]')
      )
      expect(capture.records).toHaveLength(2)
      expect(agentSessionCalls).toHaveLength(2)
      expectWrite(
        { records: capture.records, calls: agentSessionCalls },
        0,
        'acp-text-task',
        'Naming helper files could not be removed'
      )
      expectWrite(
        { records: capture.records, calls: agentSessionCalls },
        1,
        'acp-text-task',
        'Naming helper protocol cleanup failed'
      )
      expectNoMarkers([...capture.records, ...capture.calls])
    } finally {
      capture.restore()
    }
  })
})
