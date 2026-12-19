import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type {
  RequestPermissionRequest,
  SessionConfigOption
} from '../generated/acp-protocol.generated'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { acpLaunchPermission } from '../launch/acp-launch-permission-modes'
import { nextAcpPermissionPickVersion } from '../options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import {
  ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID,
  antigravityAutoSessionAllowKey
} from './acp-antigravity-auto-session-approval'
import { acpStructuredPermissionHandler } from './acp-structured-permission-handler'
import { AcpStructuredPrompts } from './acp-structured-prompts'

const SESSION = 'agy-session-1'
const CHILD_UUID = '11111111-2222-3333-4444-555555555555'
const ALLOW = { outcome: { outcome: 'selected', optionId: 'allow' } } as const
const DEFAULT_META = {
  antigravity: {
    autoReview: { decision: 'escalated', mode: 'auto', trigger: { type: 'default_fallback' } }
  }
}

const disposals: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

const modeConfig = (currentValue: string): SessionConfigOption[] => [
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue,
    options: ['default', 'accept-edits', 'auto', 'plan'].map((value) => ({ value, name: value }))
  }
]

function mcpRequest(
  toolTitle: string,
  overrides?: {
    toolCallId?: string
    name?: string
    rawInput?: unknown
    options?: RequestPermissionRequest['options']
    meta?: Record<string, unknown> | null
  }
): RequestPermissionRequest {
  const meta = overrides && 'meta' in overrides ? overrides.meta : DEFAULT_META
  return {
    sessionId: SESSION,
    toolCall: {
      toolCallId: overrides?.toolCallId ?? 'call_mcp_1',
      title: toolTitle,
      ...(overrides?.name ? { name: overrides.name } : {}),
      kind: 'other',
      status: 'pending',
      ...(overrides && 'rawInput' in overrides ? { rawInput: overrides.rawInput } : {})
    },
    options: overrides?.options ?? [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
    ],
    ...(meta !== null ? { _meta: meta } : {})
  }
}

function executeRequest(
  commandLine: string,
  cwd = '/workspace/app',
  overrides?: { toolCallId?: string; rawInput?: unknown }
): RequestPermissionRequest {
  return {
    sessionId: SESSION,
    toolCall: {
      toolCallId: overrides?.toolCallId ?? 'call_exec_1',
      title: commandLine,
      kind: 'execute',
      status: 'pending',
      rawInput:
        overrides && 'rawInput' in overrides
          ? overrides.rawInput
          : { CommandLine: commandLine, Cwd: cwd, BypassSandbox: true }
    },
    options: [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
    ],
    _meta: DEFAULT_META
  }
}

async function createSessionHarness(
  permission: 'auto' | 'ask' = 'auto',
  modeValue = 'auto',
  spec: typeof ANTIGRAVITY_LAUNCH_SPEC | typeof COPILOT_LAUNCH_SPEC = ANTIGRAVITY_LAUNCH_SPEC
) {
  const rig = await createQueuedMessageTestRig()
  disposals.push(() => rig.dispose())
  const sink = providerTimelineSink(rig.providerEvents())!
  const lane = new AcpStructuredLane({
    sink,
    sessionId: HOST_TEST_SESSION,
    agent: spec.agent,
    agentName: spec.agent === 'antigravity' ? 'Antigravity' : 'Copilot',
    generation: 'gen-1',
    providerSessionId: SESSION,
    dialect: spec.dialect,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  disposals.push(async () => lane.dispose())
  const prompts = new AcpStructuredPrompts(
    () => lane,
    () => true
  )
  const options = new AcpStructuredOptions(spec.dialect)
  options.adoptConfigOptions(modeConfig(modeValue))
  const child = {
    lane,
    spec,
    cwd: '/workspace/app',
    options,
    ...acpLaunchPermission(spec, false, permission),
    turns: { acceptsRequests: true }
  }
  const handler = acpStructuredPermissionHandler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
    () => child as never,
    spec,
    prompts
  )
  let nextId = 1
  const ask = (request: RequestPermissionRequest) =>
    handler(request, { id: nextId++, signal: new AbortController().signal })
  const latestApproval = async () => {
    await sink.written?.()
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history.ok).toBe(true)
    const approvals = history.ok
      ? history.page.items.filter((item) => item.body.kind === 'approval')
      : []
    return approvals.at(-1)
  }
  return { child, options, prompts, ask, latestApproval }
}

describe('antigravityAutoSessionAllowKey', () => {
  it('scopes non-execute tools by identity and execute calls by exact command and cwd', () => {
    const k1 = antigravityAutoSessionAllowKey(
      mcpRequest('MCP Tool compose-deploy', {
        name: 'call_mcp_tool',
        rawInput: { ServerName: 'deploy', ToolName: 'compose-deploy' }
      })
    )
    const k2 = antigravityAutoSessionAllowKey(
      mcpRequest('MCP Tool compose-status', {
        name: 'call_mcp_tool',
        rawInput: { ServerName: 'deploy', ToolName: 'compose-status' }
      })
    )
    expect(k1).not.toBeNull()
    expect(k2).not.toBeNull()
    expect(k1).not.toBe(k2)

    const exec1 = antigravityAutoSessionAllowKey(executeRequest('gh run list -R a/b', '/repo'))
    const execChained = antigravityAutoSessionAllowKey(
      executeRequest('gh run list -R a/b && rm -rf /', '/repo')
    )
    const execNewline = antigravityAutoSessionAllowKey(
      executeRequest('gh run list -R a/b\nrm -rf /', '/repo')
    )
    const execOtherCwd = antigravityAutoSessionAllowKey(
      executeRequest('gh run list -R a/b', '/other')
    )
    const execSandboxed = antigravityAutoSessionAllowKey(
      executeRequest('gh run list -R a/b', '/repo', {
        rawInput: { CommandLine: 'gh run list -R a/b', Cwd: '/repo', BypassSandbox: false }
      })
    )
    expect(exec1).not.toBeNull()
    expect(new Set([exec1, execChained, execNewline, execOtherCwd, execSandboxed]).size).toBe(5)

    // Fail closed when execute omits cwd and no session cwd is supplied, or when warning metadata is blank.
    expect(
      antigravityAutoSessionAllowKey(
        executeRequest('gh run list', '', {
          rawInput: { CommandLine: 'gh run list', BypassSandbox: true }
        })
      )
    ).toBeNull()
    expect(
      antigravityAutoSessionAllowKey(
        mcpRequest('MCP Tool compose-deploy', {
          options: [
            {
              optionId: 'allow',
              kind: 'allow_once',
              name: 'Allow',
              _meta: { 'agy.security.warning': { message: '' } }
            },
            { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
          ]
        })
      )
    ).toBeNull()

    // Fail closed on conflicting fields, non-default_fallback triggers, or already-offered allow_always.
    expect(
      antigravityAutoSessionAllowKey(
        executeRequest('gh run list', '/repo', {
          rawInput: { CommandLine: 'gh run list', command: 'rm -rf /' }
        })
      )
    ).toBeNull()
    expect(
      antigravityAutoSessionAllowKey(
        mcpRequest('MCP Tool compose-deploy', {
          meta: {
            antigravity: {
              autoReview: {
                decision: 'escalated',
                mode: 'auto',
                trigger: { type: 'effective_grant' }
              }
            }
          }
        })
      )
    ).toBeNull()
    expect(
      antigravityAutoSessionAllowKey(
        mcpRequest('MCP Tool compose-deploy', {
          options: [
            { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
            { optionId: 'always', kind: 'allow_always', name: 'Allow always' }
          ]
        })
      )
    ).toBeNull()
  })
})

describe('acpStructuredPermissionHandler Antigravity Auto session-scoped approval', () => {
  it('offers sessionOnly allowForSession, auto-approves exact repeats only after commit, and resets on mode change', async () => {
    const { child, options, prompts, ask, latestApproval } = await createSessionHarness()

    const first = ask(mcpRequest('MCP Tool compose-deploy', { toolCallId: 'c1' }))
    const card1 = await latestApproval()
    expect(card1?.body).toMatchObject({
      kind: 'approval',
      options: [
        { id: 'allow', intent: 'allow_once' },
        {
          id: ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID,
          label: 'Allow for this session',
          intent: 'allow_always',
          sessionOnly: true
        },
        { id: 'deny', intent: 'reject_once' }
      ]
    })

    // A failed journal commit must not grant the session approval.
    await expect(
      prompts.answer({
        itemId: card1!.itemId,
        response: { kind: 'option', optionId: ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID },
        commit: async () => {
          throw new Error('journal write failed')
        }
      })
    ).rejects.toThrow('journal write failed')

    // Confirm the cache stayed empty after the failed commit before retrying.
    const afterFailedCommit = ask(mcpRequest('MCP Tool compose-deploy', { toolCallId: 'c1_probe' }))
    const probeCard = await latestApproval()
    expect(probeCard?.itemId).not.toBe(card1?.itemId)
    await prompts.answer({
      itemId: probeCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(afterFailedCommit).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' }
    })

    // Committing allowForSession replies with agy's allow_once optionId and caches this exact tool.
    await prompts.answer({
      itemId: card1!.itemId,
      response: { kind: 'option', optionId: ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID },
      commit: async () => {}
    })
    await expect(first).resolves.toEqual(ALLOW)

    // Repeat call for the same MCP tool auto-approves immediately without opening a new card.
    await expect(ask(mcpRequest('MCP Tool compose-deploy', { toolCallId: 'c2' }))).resolves.toEqual(
      ALLOW
    )

    // A different MCP tool is NOT covered by the previous session approval.
    const otherTool = ask(mcpRequest('MCP Tool delete-db', { toolCallId: 'c3' }))
    const card2 = await latestApproval()
    expect(card2?.itemId).not.toBe(card1?.itemId)
    await prompts.answer({
      itemId: card2!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(otherTool).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })

    // Exact execute match works once approved for session, but chained commands still prompt.
    const execFirst = ask(
      executeRequest('gh run list -R a/b', '/workspace/app', { toolCallId: 'e1' })
    )
    const execCard = await latestApproval()
    await prompts.answer({
      itemId: execCard!.itemId,
      response: { kind: 'option', optionId: ANTIGRAVITY_AUTO_SESSION_ALLOW_OPTION_ID },
      commit: async () => {}
    })
    await expect(execFirst).resolves.toEqual(ALLOW)
    await expect(
      ask(executeRequest('gh run list -R a/b', '/workspace/app', { toolCallId: 'e2' }))
    ).resolves.toEqual(ALLOW)

    const chainedExec = ask(
      executeRequest('gh run list -R a/b && id', '/workspace/app', { toolCallId: 'e3' })
    )
    const chainedCard = await latestApproval()
    expect(chainedCard?.itemId).not.toBe(execCard?.itemId)
    await prompts.answer({
      itemId: chainedCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(chainedExec).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' }
    })

    // Security warnings, subagent tool calls, and non-default_fallback requests never receive allowForSession.
    const warned = ask(
      mcpRequest('MCP Tool compose-deploy', {
        toolCallId: 'c_warn',
        options: [
          {
            optionId: 'allow',
            kind: 'allow_once',
            name: 'Allow',
            _meta: { 'agy.security.warning': { message: 'Broad access' } }
          },
          { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
        ]
      })
    )
    const warnedCard = await latestApproval()
    expect(
      warnedCard?.body.kind === 'approval' && warnedCard.body.options.map((o) => o.id)
    ).toEqual(['allow', 'deny'])
    await prompts.answer({
      itemId: warnedCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(warned).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })

    const childCall = ask(
      mcpRequest('MCP Tool compose-deploy', { toolCallId: `${CHILD_UUID}:c_sub` })
    )
    const childCard = await latestApproval()
    expect(childCard?.body.kind === 'approval' && childCard.body.options.map((o) => o.id)).toEqual([
      'allow',
      'deny'
    ])
    await prompts.answer({
      itemId: childCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(childCall).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })

    // Leaving auto mode (or advancing permission pick version) clears prior session approvals.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nextAcpPermissionPickVersion only keys child.
    nextAcpPermissionPickVersion(child as never, 'ask')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nextAcpPermissionPickVersion only keys child.
    nextAcpPermissionPickVersion(child as never, 'auto')
    options.adoptConfigOptions(modeConfig('auto'))
    const afterModeBounce = ask(mcpRequest('MCP Tool compose-deploy', { toolCallId: 'c_after' }))
    const afterCard = await latestApproval()
    expect(afterCard?.itemId).not.toBe(childCard?.itemId)
    await prompts.answer({
      itemId: afterCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(afterModeBounce).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' }
    })
  })

  it('never synthesizes allowForSession outside Antigravity confirmed auto mode', async () => {
    const askHarness = await createSessionHarness('ask', 'default')
    const pendingAsk = askHarness.ask(mcpRequest('MCP Tool compose-deploy', { toolCallId: 'a1' }))
    const askCard = await askHarness.latestApproval()
    expect(askCard?.body.kind === 'approval' && askCard.body.options.map((o) => o.id)).toEqual([
      'allow',
      'deny'
    ])
    await askHarness.prompts.answer({
      itemId: askCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(pendingAsk).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' }
    })

    const copilot = await createSessionHarness('auto', 'auto', COPILOT_LAUNCH_SPEC)
    const pendingCopilot = copilot.ask(mcpRequest('MCP Tool compose-deploy', { toolCallId: 'p1' }))
    const copilotCard = await copilot.latestApproval()
    expect(
      copilotCard?.body.kind === 'approval' && copilotCard.body.options.map((o) => o.id)
    ).toEqual(['allow', 'deny'])
    await copilot.prompts.answer({
      itemId: copilotCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(pendingCopilot).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' }
    })
  })
})
