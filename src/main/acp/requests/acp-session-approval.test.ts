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
  ACP_SESSION_ALLOW_OPTION_ID,
  acpSessionAllowKey,
  safeExecuteCommandPrefix
} from './acp-session-approval'
import { acpStructuredPermissionHandler } from './acp-structured-permission-handler'
import { AcpStructuredPrompts } from './acp-structured-prompts'

const SESSION = 'acp-session-1'
const CHILD_UUID = '11111111-2222-3333-4444-555555555555'
const ALLOW = { outcome: { outcome: 'selected', optionId: 'allow' } } as const
const DENY = { outcome: { outcome: 'selected', optionId: 'deny' } } as const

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
  }
): RequestPermissionRequest {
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
    ]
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
    ]
  }
}

async function createSessionHarness(
  permission: 'ask' | 'auto' = 'ask',
  modeValue = 'default',
  spec: typeof ANTIGRAVITY_LAUNCH_SPEC | typeof COPILOT_LAUNCH_SPEC = COPILOT_LAUNCH_SPEC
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

describe('safeExecuteCommandPrefix & acpSessionAllowKey', () => {
  it('derives safe prefixes for simple commands and falls back to exact on metacharacters, shells, or restricted subcommands', () => {
    expect(safeExecuteCommandPrefix('gh pr view 123 -R stablyai/orca')).toEqual([
      'gh',
      'pr',
      'view'
    ])
    expect(safeExecuteCommandPrefix('git diff src/a.ts')).toEqual(['git', 'diff'])
    expect(safeExecuteCommandPrefix('git.exe status --short')).toEqual(['git.exe', 'status'])
    expect(safeExecuteCommandPrefix('GIT status')).toEqual(['GIT', 'status'])
    expect(safeExecuteCommandPrefix('go test ./...')).toEqual(['go', 'test'])

    for (const unsafe of [
      'constructor x',
      'toString x',
      'npm test --workspace safe',
      'pnpm test src/a.test.ts',
      'gh pr view 123 && rm -rf /',
      'gh pr view 123\nid',
      'gh pr view 123 | sh',
      'gh pr merge 123',
      'git branch --list',
      'git branch -D victim',
      'git push origin main',
      'git diff --output /tmp/pwn src/a.ts',
      'git diff --output=/tmp/pwn src/a.ts',
      'git diff --outpu[t] /tmp/result a',
      'git diff @opts -- a',
      'git\u000bstatus --short',
      'git\u00a0status --short',
      'git diff -o/tmp/pwn src/a.ts',
      'git diff --no-index /etc/passwd /dev/null',
      'git grep -Osh pattern',
      'git grep -nOsh needle',
      'git -c core.fsmonitor=evil status',
      'go test -exec sh ./...',
      'go test -test.cpuprofile /tmp/x ./...',
      'go test --cpuprofile /tmp/x ./...',
      'go vet -vettool ./x ./...',
      'go vet --vettool ./x ./...',
      'python3.11 myscript',
      'rm.exe -rf dist',
      'bash.exe -c echo',
      'bash -c echo',
      'node script.js',
      'rm -rf dist',
      'curl https://example.com',
      'ls'
    ]) {
      expect(safeExecuteCommandPrefix(unsafe), unsafe).toBeNull()
    }

    // Same safe prefix matches across arguments, but never across sandbox posture, cwd, or injected tails.
    const view1 = acpSessionAllowKey(executeRequest('gh pr view 100 -R a/b', '/repo'))
    const view2 = acpSessionAllowKey(executeRequest('gh pr view 200 -R a/b', '/repo'))
    const viewInjected = acpSessionAllowKey(executeRequest('gh pr view 200 -R a/b && id', '/repo'))
    const viewOtherCwd = acpSessionAllowKey(executeRequest('gh pr view 200 -R a/b', '/other'))
    const viewSandboxed = acpSessionAllowKey(
      executeRequest('gh pr view 200 -R a/b', '/repo', {
        rawInput: { CommandLine: 'gh pr view 200 -R a/b', Cwd: '/repo', BypassSandbox: false }
      })
    )
    expect(view1).not.toBeNull()
    expect(view1).toBe(view2)
    expect(new Set([view1, viewInjected, viewOtherCwd, viewSandboxed]).size).toBe(4)

    // MCP tools with explicit ServerName+ToolName match across titles, while unnamed wrappers fail closed.
    const mcp1 = acpSessionAllowKey(
      mcpRequest('MCP Tool compose-deploy (a)', {
        name: 'call_mcp_tool',
        rawInput: { ServerName: 'dokploy', ToolName: 'compose-deploy' }
      })
    )
    const mcp2 = acpSessionAllowKey(
      mcpRequest('MCP Tool compose-deploy (b)', {
        name: 'call_mcp_tool',
        rawInput: { ServerName: 'dokploy', ToolName: 'compose-deploy' }
      })
    )
    const mcpOtherServer = acpSessionAllowKey(
      mcpRequest('MCP Tool compose-deploy', {
        name: 'call_mcp_tool',
        rawInput: { ServerName: 'other', ToolName: 'compose-deploy' }
      })
    )
    expect(mcp1).toBe(mcp2)
    expect(mcp1).not.toBe(mcpOtherServer)
    expect(
      acpSessionAllowKey(mcpRequest('call_mcp_tool', { name: 'call_mcp_tool', rawInput: {} }))
    ).toBeNull()
    expect(
      acpSessionAllowKey(mcpRequest('MCP Tool', { name: 'call_mcp_tool', rawInput: {} }))
    ).toBeNull()
    expect(acpSessionAllowKey(mcpRequest('Generic Tool Title', { rawInput: {} }))).toBeNull()

    // Antigravity non-default_fallback auto-review escalations fail closed and never alias standard grants.
    const fallbackReq: RequestPermissionRequest = {
      ...executeRequest('git status --short', '/repo'),
      _meta: {
        antigravity: {
          autoReview: {
            mode: 'auto',
            decision: 'escalated',
            trigger: { type: 'default_fallback' }
          }
        }
      }
    }
    const policyReq: RequestPermissionRequest = {
      ...executeRequest('git status --short', '/repo'),
      _meta: {
        antigravity: {
          autoReview: {
            mode: 'auto',
            decision: 'escalated',
            trigger: { type: 'policy' }
          }
        }
      }
    }
    const standardKey = acpSessionAllowKey(executeRequest('git status --short', '/repo'))
    const fallbackKey = acpSessionAllowKey(fallbackReq)
    expect(fallbackKey).not.toBeNull()
    expect(fallbackKey).not.toBe(standardKey)
    expect(acpSessionAllowKey(policyReq)).toBeNull()

    // Blank warning metadata and missing cwd fail closed.
    expect(
      acpSessionAllowKey(
        executeRequest('git status', '', {
          rawInput: { CommandLine: 'git status', BypassSandbox: true }
        })
      )
    ).toBeNull()
    expect(
      acpSessionAllowKey(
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
  })
})

describe('acpStructuredPermissionHandler universal session-scoped approval', () => {
  it('works in manual ask mode across ACP agents, enforces safe prefixes, and resets on mode change or plan mode', async () => {
    const { child, options, prompts, ask, latestApproval } = await createSessionHarness(
      'ask',
      'default',
      COPILOT_LAUNCH_SPEC
    )

    // First ask-mode command offers Allow for this session alongside Allow and Deny.
    const first = ask(
      executeRequest('gh pr view 100 -R a/b', '/workspace/app', { toolCallId: 'e1' })
    )
    const card1 = await latestApproval()
    expect(card1?.body).toMatchObject({
      kind: 'approval',
      options: [
        { id: 'allow', intent: 'allow_once' },
        {
          id: ACP_SESSION_ALLOW_OPTION_ID,
          label: 'Allow for this session',
          intent: 'allow_always',
          sessionOnly: true
        },
        { id: 'deny', intent: 'reject_once' }
      ]
    })

    // Failed journal commit must leave the cache empty.
    await expect(
      prompts.answer({
        itemId: card1!.itemId,
        response: { kind: 'option', optionId: ACP_SESSION_ALLOW_OPTION_ID },
        commit: async () => {
          throw new Error('disk full')
        }
      })
    ).rejects.toThrow('disk full')

    const probe = ask(
      executeRequest('gh pr view 200 -R a/b', '/workspace/app', { toolCallId: 'e2' })
    )
    const probeCard = await latestApproval()
    expect(probeCard?.itemId).not.toBe(card1?.itemId)
    await prompts.answer({
      itemId: probeCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(probe).resolves.toEqual(DENY)

    // Committing allowForSession replies with allow_once and covers matching safe-prefix repeats.
    await prompts.answer({
      itemId: card1!.itemId,
      response: { kind: 'option', optionId: ACP_SESSION_ALLOW_OPTION_ID },
      commit: async () => {}
    })
    await expect(first).resolves.toEqual(ALLOW)
    await expect(
      ask(executeRequest('gh pr view 300 -R a/b', '/workspace/app', { toolCallId: 'e3' }))
    ).resolves.toEqual(ALLOW)

    // Injected or restricted subcommands must NOT match the prefix grant.
    const injected = ask(
      executeRequest('gh pr view 300 -R a/b && id', '/workspace/app', { toolCallId: 'e4' })
    )
    const injectedCard = await latestApproval()
    expect(injectedCard?.itemId).not.toBe(probeCard?.itemId)
    await prompts.answer({
      itemId: injectedCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(injected).resolves.toEqual(DENY)

    // Entering Copilot's native Plan mode URI clears prior session grants and suppresses allowForSession.
    const copilotPlanId = COPILOT_LAUNCH_SPEC.dialect.interactionModes!.plan
    options.adoptConfigOptions([
      {
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: copilotPlanId,
        options: ['default', copilotPlanId].map((value) => ({ value, name: value }))
      }
    ])
    const inPlan = ask(
      executeRequest('gh pr view 400 -R a/b', '/workspace/app', { toolCallId: 'e5' })
    )
    const planCard = await latestApproval()
    expect(planCard?.body.kind === 'approval' && planCard.body.options.map((o) => o.id)).toEqual([
      'allow',
      'deny'
    ])
    await prompts.answer({
      itemId: planCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(inPlan).resolves.toEqual(DENY)

    // Returning to default, installing a grant, then round-tripping A -> plan -> A via adoptCurrentMode
    // with no intervening permission request must still invalidate the prior grant.
    options.adoptConfigOptions(modeConfig('default'))
    const grantAgain = ask(
      executeRequest('gh pr view 450 -R a/b', '/workspace/app', { toolCallId: 'e5b' })
    )
    const grantAgainCard = await latestApproval()
    await prompts.answer({
      itemId: grantAgainCard!.itemId,
      response: { kind: 'option', optionId: ACP_SESSION_ALLOW_OPTION_ID },
      commit: async () => {}
    })
    await expect(grantAgain).resolves.toEqual(ALLOW)

    options.adoptCurrentMode('plan')
    options.adoptCurrentMode('default')
    const afterRoundTrip = ask(
      executeRequest('gh pr view 460 -R a/b', '/workspace/app', { toolCallId: 'e5c' })
    )
    const roundTripCard = await latestApproval()
    expect(roundTripCard?.itemId).not.toBe(grantAgainCard?.itemId)
    await prompts.answer({
      itemId: roundTripCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(afterRoundTrip).resolves.toEqual(DENY)

    // Advancing permission pick version also prevents stale reuse.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nextAcpPermissionPickVersion only keys child.
    nextAcpPermissionPickVersion(child as never, 'ask')
    const afterMode = ask(
      executeRequest('gh pr view 500 -R a/b', '/workspace/app', { toolCallId: 'e6' })
    )
    const afterCard = await latestApproval()
    expect(afterCard?.itemId).not.toBe(roundTripCard?.itemId)
    await prompts.answer({
      itemId: afterCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(afterMode).resolves.toEqual(DENY)
  })

  it('never offers allowForSession for Antigravity warnings or subagent tool calls', async () => {
    const agy = await createSessionHarness('ask', 'default', ANTIGRAVITY_LAUNCH_SPEC)

    const warned = agy.ask(
      mcpRequest('MCP Tool compose-deploy', {
        toolCallId: 'w1',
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
    const warnedCard = await agy.latestApproval()
    expect(
      warnedCard?.body.kind === 'approval' && warnedCard.body.options.map((o) => o.id)
    ).toEqual(['allow', 'deny'])
    await agy.prompts.answer({
      itemId: warnedCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(warned).resolves.toEqual(DENY)

    const childCall = agy.ask(
      mcpRequest('MCP Tool compose-deploy', { toolCallId: `${CHILD_UUID}:c1` })
    )
    const childCard = await agy.latestApproval()
    expect(childCard?.body.kind === 'approval' && childCard.body.options.map((o) => o.id)).toEqual([
      'allow',
      'deny'
    ])
    await agy.prompts.answer({
      itemId: childCard!.itemId,
      response: { kind: 'option', optionId: 'deny' },
      commit: async () => {}
    })
    await expect(childCall).resolves.toEqual(DENY)
  })
})
