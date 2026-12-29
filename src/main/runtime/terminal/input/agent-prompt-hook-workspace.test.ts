import { afterEach, describe, expect, it } from 'vitest'
import { runPluginHookChain } from '#shared/plugins/workers/plugin-hook-chain'
import { runPluginWorkerHookHandlers } from '#shared/plugins/workers/plugin-worker-hooks'
import { runAgentPromptPluginHook } from './terminal-send-plugin-hook'
import { OrcaRuntimeService } from '../../orca-runtime'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'

const GIT_WORKTREE_ID = 'repo-1::C:\\code\\feature'
const PANE_HANDLE = 'term_pane_only'
const PANE_LEAF_ID = '11111111-1111-4111-8111-111111111111'

/** The `agent.prompt.before` event for a prompt sent through `bind`. */
async function promptEventFor(
  bind: (parts: OrcaRuntimeService['parts']) => string
): Promise<unknown> {
  let seen: unknown
  // Denying ends the send before delivery, which this contract says nothing about.
  setPluginHookRunner({
    wants: (event) => event === 'agent.prompt.before',
    run: async (_event, payload) => {
      seen = payload
      return { kind: 'deny', pluginKey: 'test.plugin', reason: 'seen' }
    }
  })
  const runtime = new OrcaRuntimeService()
  await expect(
    runtime.parts.input.sendTerminalAgentPrompt(bind(runtime.parts), 'hello', {
      inputKind: 'driving'
    })
  ).rejects.toThrow('denied by plugin')
  return seen
}

/** The `agent.prompt.before` event for a prompt sent to a terminal of `worktreeId`. */
async function promptEvent(worktreeId: string): Promise<unknown> {
  return promptEventFor(({ registry, records }) => {
    registry.registerPty('pty-1', worktreeId)
    return records.issuePtyHandle(records.ptysById.get('pty-1')!)
  })
}

describe('agent.prompt.before names the terminal’s workspace and project', () => {
  afterEach(() => setPluginHookRunner(null))

  it('keeps prompt rewrites when only the workspace ID exceeds the hook limit', async () => {
    const atLimit = GIT_WORKTREE_ID.padEnd(2048, 'a')
    expect(await promptEvent(atLimit)).toMatchObject({ workspaceId: atLimit, projectId: 'repo-1' })

    let seen: unknown
    setPluginHookRunner({
      wants: (event) => event === 'agent.prompt.before',
      run: (event, payload) =>
        runPluginHookChain({
          event,
          payload,
          participants: ['test.plugin'],
          invoke: async (_key, current) => {
            seen = current
            return runPluginWorkerHookHandlers(
              [(_event, next) => next({ prompt: 'redacted' })],
              current
            )
          },
          log: () => {},
          now: Date.now
        })
    })
    const prompt = await runAgentPromptPluginHook(
      {
        handle: PANE_HANDLE,
        prompt: 'original',
        inputKind: 'driving',
        agent: null,
        worktreeId: `${atLimit}a`
      },
      async () => {}
    )
    expect(prompt).toBe('redacted')
    expect(seen).toMatchObject({ workspaceId: null, projectId: 'repo-1' })
  })

  it.each([
    {
      label: 'a git worktree',
      worktreeId: GIT_WORKTREE_ID,
      workspaceId: GIT_WORKTREE_ID,
      projectId: 'repo-1'
    },
    {
      label: 'a folder workspace',
      worktreeId: 'folder:f1',
      workspaceId: 'folder:f1',
      projectId: null
    },
    {
      label: 'a floating terminal',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      workspaceId: null,
      projectId: null
    }
  ])('for $label', async ({ worktreeId, workspaceId, projectId }) => {
    expect(await promptEvent(worktreeId)).toMatchObject({ workspaceId, projectId })
  })

  it('for a PTY whose workspace was inferred from cwd', async () => {
    const event = await promptEventFor(({ registry, records }) => {
      const pty = registry.recordPtyWorktree('pty-cwd', GIT_WORKTREE_ID, {
        connected: true,
        worktreeInferredFromCwd: true
      })
      return records.issuePtyHandle(pty)
    })
    expect(event).toMatchObject({ workspaceId: null, projectId: null })
  })

  it('for a pane with no runtime PTY', async () => {
    const event = await promptEventFor(({ records, host }) => {
      // A window pane's handle has no runtime PTY of its own; its record still names both.
      records.terminalIdentity.setHandle(PANE_HANDLE, {
        handle: PANE_HANDLE,
        runtimeId: host.runtimeId,
        rendererGraphEpoch: 0,
        worktreeId: GIT_WORKTREE_ID,
        tabId: 'tab-pane',
        leafId: PANE_LEAF_ID,
        ptyId: null,
        ptyGeneration: 0
      })
      return PANE_HANDLE
    })
    expect(event).toMatchObject({ workspaceId: GIT_WORKTREE_ID, projectId: 'repo-1' })
  })
})
