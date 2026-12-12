import { afterEach, describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'

type RuntimeInternals = {
  registerPty: (ptyId: string, worktreeId: string) => void
  issuePtyHandle: (pty: unknown) => string
  ptysById: Map<string, unknown>
}

/** The `agent.prompt.before` event for a prompt sent to a terminal of `worktreeId`. */
async function promptEvent(worktreeId: string): Promise<unknown> {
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as RuntimeInternals
  internals.registerPty('pty-1', worktreeId)
  const handle = internals.issuePtyHandle(internals.ptysById.get('pty-1'))
  await expect(
    runtime.sendTerminalAgentPrompt(handle, 'hello', { inputKind: 'driving' })
  ).rejects.toThrow('denied by plugin')
  return seen
}

describe('agent.prompt.before names the terminal’s workspace and project', () => {
  afterEach(() => setPluginHookRunner(null))

  it.each([
    {
      label: 'a git worktree',
      worktreeId: 'repo-1::C:\\code\\feature',
      workspaceId: 'repo-1::C:\\code\\feature',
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
})
