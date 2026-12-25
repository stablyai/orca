// The owner's plugins see and act on a teammate's agents on this host as they do a paired computer's:
// named by the Home they run in, never by the teammate's own workspace key. The owner's own agents
// reach plugins exactly as before.
import { afterEach, expect, it } from 'vitest'
import { buildBody, postHookEvent } from '../../agent-hooks/server/testing/server.test-fixtures'
import {
  AGENT_TOOL_DECISION_HEADER,
  CLAUDE_PRE_TOOL_USE_DECISION
} from '../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { rig, settleTeammateRig } from './teammate-tabs.test-support'
import { agentHooks, bothTerminals } from './teammate-terminals.test-support'

afterEach(async () => {
  setPluginHookRunner(null)
  await settleTeammateRig()
})

type Rig = Awaited<ReturnType<typeof rig>>
type Hooks = Awaited<ReturnType<typeof agentHooks>>

/** A Claude Code PreToolUse post from a terminal's pane, waiting on Orca's answer. */
const preToolUse = (r: Rig, hooks: Hooks, terminalTabId: string, session: string) => {
  const [tabId, leafId] = terminalTabId.split('::')
  return postHookEvent(
    hooks.server,
    buildBody(
      {
        hook_event_name: 'PreToolUse',
        session_id: session,
        tool_name: 'Bash',
        tool_input: { command: 'ls' }
      },
      { paneKey: makePaneKey(tabId!, leafId!), tabId: tabId!, worktreeId: r.workspace }
    ),
    '/hook/claude',
    { [AGENT_TOOL_DECISION_HEADER]: CLAUDE_PRE_TOOL_USE_DECISION }
  )
}

it('runs an owner’s plugin on a teammate’s agent tool call, named by the Home, and lets it deny', async () => {
  const r = await rig()
  const { mates } = await bothTerminals(r)
  const hooks = await agentHooks(r)
  const seen: unknown[] = []
  setPluginHookRunner({
    wants: (event) => event === 'agent.tool.before',
    run: async (_event, payload) => {
      seen.push(payload)
      return { kind: 'deny', pluginKey: 'guard', reason: 'not here' }
    }
  })
  try {
    const answer = await preToolUse(r, hooks, mates.id, 'mate-session')

    expect(answer.status).toBe(200)
    expect(JSON.parse(await answer.text())).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' }
    })
    expect(seen).toMatchObject([{ workspaceId: r.workspace, tool: 'Bash' }])
    expect(JSON.stringify(seen)).not.toContain('person:')
  } finally {
    hooks.detach()
  }
})
