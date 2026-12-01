import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, expect, it } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { agentSessionMessagePayload } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { closeTestJournalHostDatabase } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId,
  resetHostTestOperationIds
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { claudeAndCodexDeclared } from '../../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import {
  ClaudeControlRequestTimeoutError,
  setClaudePermissionMode
} from '../../sdk-transport/claude-agent-sdk-control-requests'
import { claudeUnwrittenUserMessageError } from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'

const CALLER = { callerKey: 'client-1' }
const AUTO_SETTINGS_WARNING =
  "Claude's settings turn off Approve for me (disableAutoMode), so Claude uses Ask for approval instead."
const UNCONFIRMED_WARNING =
  "Full access is off, and Claude hasn't confirmed which approval mode it uses."

const cleanupPaths: string[] = []

afterEach(async () => {
  for (const path of cleanupPaths.splice(0)) {
    await rm(path, { recursive: true, force: true }).catch(() => {})
  }
})

type FakeConnectionScenario = {
  permissionMode: 'auto' | 'bypassPermissions'
  openedMode: PermissionMode
  settings: Record<string, unknown> | (() => Promise<Record<string, unknown>>)
  reply?: (mode: PermissionMode) => Promise<void>
  failNextSend?: () => Error | null
  holdResult?: Promise<void>
}

let rigCount = 0

async function openRealHostRig(root: string, scenario: FakeConnectionScenario) {
  const rigId = ++rigCount
  const store = await openTestAgentSessionRecordStore(root)
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const sentMessages: Record<string, unknown>[] = []
  const logs: string[] = []
  const logger: StructuredAgentSessionLogger = {
    warn: (message, fields) => {
      logs.push(`WARN ${message} ${JSON.stringify(fields)}`)
    },
    error: (message, fields) => {
      logs.push(`ERROR ${message} ${JSON.stringify(fields)}`)
    }
  }
  let onMessage: ClaudeStreamJsonConnectionHandlers['onMessage']
  const sendMode = setClaudePermissionMode({
    setPermissionMode: async () => {}
  })
  const existingFence = store.getRecord(HOST_TEST_SESSION)?.lease.runtimeFence ?? null
  let host!: StructuredAgentSessionHost
  const adapter = new ClaudeStructuredSessionAdapter({
    logger,
    onDispatchSettledLate: (settlement) => {
      void host.settleLateDispatch(settlement)
    },
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: 'claude',
      options: { permissionMode: scenario.permissionMode },
      cwd: '/workspace',
      claudeConfigDir: '/claude',
      providerSessionId: HOST_TEST_THREAD,
      resumeLeafUuid: null,
      resumesTranscript: existingFence !== null,
      continuesChain: existingFence !== null,
      cliFlag: async () => 'unknown'
    }),
    readProcessStartTime: async () => 1,
    openConnection: async (_launch, handlers) => {
      onMessage = handlers?.onMessage
      let closed = false
      const unused = async (): Promise<never> => {
        throw new Error('Unexpected Claude request')
      }
      const connection: ClaudeStreamJsonConnection = {
        pid: 42,
        spawned: Promise.resolve(),
        get closed() {
          return closed
        },
        exitVerdict: { root: 'live', tree: 'live' },
        send: async (message, authorize) => {
          await authorize?.()
          const sendError = scenario.failNextSend?.()
          if (sendError) {
            throw sendError
          }
          sentMessages.push(message)
          const uuid = typeof message.uuid === 'string' ? message.uuid : 'u'
          onMessage?.({
            type: 'user',
            uuid,
            parent_tool_use_id: null,
            session_id: HOST_TEST_THREAD,
            message: message.message
          })
          const finishTurn = () => {
            onMessage?.({
              type: 'result',
              subtype: 'success',
              is_error: false,
              session_id: HOST_TEST_THREAD
            })
          }
          if (scenario.holdResult) {
            void scenario.holdResult.then(finishTurn)
          } else {
            finishTurn()
          }
        },
        close: async () => {
          closed = true
          return true
        },
        interrupt: async () => {},
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode: (mode, options) =>
          sendMode(mode, options).then(() => scenario.reply?.(mode)),
        applyFlagSettings: async () => {},
        stopTask: unused,
        backgroundTask: unused,
        supportedModels: async () => [],
        mcpServerStatus: async () => [],
        initializationResult: async () => {
          queueMicrotask(() => {
            onMessage?.({
              type: 'system',
              subtype: 'init',
              session_id: HOST_TEST_THREAD,
              permissionMode: scenario.openedMode
            })
          })
          return { current_permission_mode: scenario.openedMode }
        },
        getSettings: async () =>
          typeof scenario.settings === 'function' ? await scenario.settings() : scenario.settings,
        getContextUsage: unused,
        renameSession: unused
      }
      return connection
    }
  })

  let spawnCount = 0
  host = new StructuredAgentSessionHost({
    agents: claudeAndCodexDeclared(),
    logger,
    store,
    adapter,
    journalDatabase,
    claimKeyId: `key-${rigId}`,
    mintSpawnToken: () => `spawn-${rigId}-${++spawnCount}`,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    now: () => HOST_TEST_NOW + rigId * 1_000
  })

  const attachResult = await host.attach(
    CALLER,
    hostTestAttachParams(existingFence, {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: existingFence,
        payloadFingerprint: ''
      },
      provider: 'claude',
      agent: 'claude',
      providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
    })
  )
  expect(attachResult).toMatchObject({ ok: true })
  const fence = attachResult.ok ? attachResult.fence : 1

  const readItems = async () => {
    const page = await host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    if (!page.ok) {
      throw new Error('history refused')
    }
    return page.page.items
  }

  const sendPrompt = async (text: string) => {
    const body = hostTestMessage(text)
    const clientOperationId = hostTestOperationId()
    const fields = { body: agentSessionMessagePayload(body) }
    const result = await host.send(CALLER, {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId,
        expectedRuntimeFence: fence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.send',
          sessionId: HOST_TEST_SESSION,
          fields
        })
      },
      ...fields,
      body,
      userSend: true as const
    })
    expect(result).toMatchObject({ ok: true })
    return clientOperationId
  }

  const close = async (closeDb = false) => {
    await host.flushAllStreamedEvents()
    await adapter.closeAll()
    if (closeDb) {
      await closeTestJournalHostDatabase(root)
    }
  }

  return { host, adapter, sentMessages, logs, readItems, sendPrompt, close }
}

function hasPromptText(
  item: { body: { kind: string; blocks?: readonly { type: string; text?: string }[] } },
  text: string
): boolean {
  return (
    item.body.kind === 'message' &&
    (item.body.blocks?.some((block) => block.type === 'text' && block.text === text) ?? false)
  )
}

it('places prompt before fallback warning through real host, SQLite journal, and Claude adapter; stays silent on idle open and recovered restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-perm-order-'))
  cleanupPaths.push(root)
  resetHostTestOperationIds()

  const first = await openRealHostRig(root, {
    permissionMode: 'auto',
    openedMode: 'default',
    settings: { effective: { disableAutoMode: 'disable' } }
  })
  try {
    // Idle open must never write a fallback warning into SQLite.
    await eventually(async () => {
      const items = await first.readItems()
      expect(items.filter((item) => item.body.kind === 'status')).toEqual([])
    })

    await first.sendPrompt('first prompt')
    await eventually(async () => {
      const items = await first.readItems()
      const prompt = items.find((item) => hasPromptText(item, 'first prompt'))
      const warnings = items.filter(
        (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
      )
      expect(prompt).toBeDefined()
      expect(warnings).toHaveLength(1)
      expect(prompt!.sequence).toBeLessThan(warnings[0].sequence)
      const scope = warnings[0].turnScope
      expect(scope?.kind).toBe('turn')
      const turnItemId = scope?.kind === 'turn' ? scope.turnItemId : undefined
      const turnRow = items.find((item) => item.itemId === turnItemId)
      expect(turnRow?.body.kind).toBe('turn')
    })

    // Same-session second turn dedupes the warning.
    await first.sendPrompt('second prompt')
    await eventually(async () => {
      expect(first.sentMessages).toHaveLength(2)
      const items = await first.readItems()
      expect(items.some((item) => hasPromptText(item, 'second prompt'))).toBe(true)
      const warnings = items.filter(
        (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
      )
      expect(warnings).toHaveLength(1)
    })
    await eventually(async () => {
      const session = first.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)
      const pending = await session?.journal.reads.pendingSubmissions()
      expect(pending).toEqual([])
    })
  } finally {
    await first.close()
  }

  // Fresh process (restart), still blocked: idle open writes nothing, next turn warns again after its prompt.
  const second = await openRealHostRig(root, {
    permissionMode: 'auto',
    openedMode: 'default',
    settings: { effective: { disableAutoMode: 'disable' } }
  })
  try {
    const beforeSend = await second.readItems()
    expect(
      beforeSend.filter(
        (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
      )
    ).toHaveLength(1)

    await second.sendPrompt('third prompt after restart')
    await eventually(async () => {
      expect(second.sentMessages, second.logs.join('\n')).toHaveLength(1)
      const items = await second.readItems()
      const prompt = items.find((item) => hasPromptText(item, 'third prompt after restart'))
      const warnings = items.filter(
        (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
      )
      expect(prompt).toBeDefined()
      expect(warnings).toHaveLength(2)
      expect(prompt!.sequence).toBeLessThan(warnings[1].sequence)
      const secondScope = warnings[1].turnScope
      expect(secondScope?.kind).toBe('turn')
      const secondTurnItemId = secondScope?.kind === 'turn' ? secondScope.turnItemId : undefined
      expect(secondTurnItemId).toBeDefined()
      expect(secondTurnItemId).not.toBe(
        warnings[0].turnScope?.kind === 'turn' ? warnings[0].turnScope.turnItemId : undefined
      )
      const secondTurnRow = items.find((item) => item.itemId === secondTurnItemId)
      expect(secondTurnRow?.body.kind).toBe('turn')
    })
    await eventually(async () => {
      const session = second.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)
      const pending = await session?.journal.reads.pendingSubmissions()
      expect(pending).toEqual([])
    })
  } finally {
    await second.close()
  }

  // Fresh process (restart), recovered: silent on idle open and next turn, no "again" row, history intact.
  const third = await openRealHostRig(root, {
    permissionMode: 'auto',
    openedMode: 'auto',
    settings: { effective: {} }
  })
  try {
    await third.sendPrompt('fourth prompt recovered')
    await eventually(async () => {
      expect(third.sentMessages).toHaveLength(1)
      const items = await third.readItems()
      expect(items.some((item) => hasPromptText(item, 'fourth prompt recovered'))).toBe(true)
      const statusRows = items.filter((item) => item.body.kind === 'status')
      expect(statusRows).toHaveLength(2)
      expect(
        statusRows.every(
          (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
        )
      ).toBe(true)
    })
  } finally {
    await third.close(true)
  }
})

it('places prompt before independent Full-access unconfirmed warning through real host, SQLite journal, and Claude adapter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-perm-unconfirmed-'))
  cleanupPaths.push(root)
  resetHostTestOperationIds()

  const rig = await openRealHostRig(root, {
    permissionMode: 'bypassPermissions',
    openedMode: 'default',
    settings: { effective: { permissions: { disableBypassPermissionsMode: 'disable' } } },
    reply: async (mode) => {
      if (mode === 'auto') {
        throw new ClaudeControlRequestTimeoutError('set_permission_mode')
      }
    }
  })
  try {
    // Idle open emits nothing even when the startup fallback ends unconfirmed.
    const idleItems = await rig.readItems()
    expect(idleItems.filter((item) => item.body.kind === 'status')).toEqual([])

    await rig.sendPrompt('run build')
    await eventually(async () => {
      const items = await rig.readItems()
      const prompt = items.find((item) => hasPromptText(item, 'run build'))
      const warnings = items.filter(
        (item) => item.body.kind === 'status' && item.body.text === UNCONFIRMED_WARNING
      )
      expect(prompt).toBeDefined()
      expect(warnings).toHaveLength(1)
      expect(prompt!.sequence).toBeLessThan(warnings[0].sequence)
      const scope = warnings[0].turnScope
      expect(scope?.kind).toBe('turn')
      const turnItemId = scope?.kind === 'turn' ? scope.turnItemId : undefined
      const turnRow = items.find((item) => item.itemId === turnItemId)
      expect(turnRow?.body.kind).toBe('turn')
    })
  } finally {
    await rig.close(true)
  }
})

it('sends Turn 1 without waiting for pending startup settings when Ask is established and classifies the warning once settings settle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-perm-slow-settings-'))
  cleanupPaths.push(root)
  resetHostTestOperationIds()

  const settingsGate = Promise.withResolvers<Record<string, unknown>>()
  const turnGate = Promise.withResolvers<void>()
  const rig = await openRealHostRig(root, {
    permissionMode: 'auto',
    openedMode: 'default',
    settings: () => settingsGate.promise,
    holdResult: turnGate.promise
  })
  try {
    await rig.sendPrompt('turn 1 while settings pending')
    // Must reach Claude immediately without blocking on pending startup settings.
    await eventually(async () => {
      expect(rig.sentMessages).toHaveLength(1)
    })
    settingsGate.resolve({ effective: { disableAutoMode: 'disable' } })
    await eventually(async () => {
      const items = await rig.readItems()
      const prompt = items.find((item) => hasPromptText(item, 'turn 1 while settings pending'))
      const warnings = items.filter(
        (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
      )
      expect(prompt).toBeDefined()
      expect(warnings).toHaveLength(1)
      expect(prompt!.sequence).toBeLessThan(warnings[0].sequence)
      expect(warnings[0].turnScope?.kind).toBe('turn')
    })
    turnGate.resolve()
  } finally {
    turnGate.resolve()
    await rig.close(true)
  }
})

it('does not claim or journal a permission warning on a provably unwritten transport failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-perm-unwritten-'))
  cleanupPaths.push(root)
  resetHostTestOperationIds()

  let failFirst = true
  const rig = await openRealHostRig(root, {
    permissionMode: 'auto',
    openedMode: 'default',
    settings: { effective: { disableAutoMode: 'disable' } },
    failNextSend: () => {
      if (!failFirst) {
        return null
      }
      failFirst = false
      return claudeUnwrittenUserMessageError(new Error('write EPIPE'))
    }
  })
  try {
    await rig.sendPrompt('unwritten attempt')
    await eventually(async () => {
      const session = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)
      const pending = await session?.journal.reads.pendingSubmissions()
      expect(pending).toEqual([])
    })
    const afterFailed = await rig.readItems()
    expect(
      afterFailed.filter(
        (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
      )
    ).toEqual([])

    await rig.sendPrompt('retried send')
    await eventually(async () => {
      const items = await rig.readItems()
      const prompt = items.find((item) => hasPromptText(item, 'retried send'))
      const warnings = items.filter(
        (item) => item.body.kind === 'status' && item.body.text === AUTO_SETTINGS_WARNING
      )
      expect(prompt).toBeDefined()
      expect(warnings).toHaveLength(1)
      expect(prompt!.sequence).toBeLessThan(warnings[0].sequence)
      expect(warnings[0].turnScope?.kind).toBe('turn')
    })
  } finally {
    await rig.close(true)
  }
})
