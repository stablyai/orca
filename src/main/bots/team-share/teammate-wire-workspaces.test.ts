// A teammate's own workspace goes out as its Home only where an answer names a workspace: an id field
// or a map keyed by workspace. Free text that happens to spell a person key goes out as written.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { root } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import { runPluginHook, setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import { toWireWorkspaces } from './teammate-wire-workspace-values'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(async () => {
  setPluginHookRunner(null)
  await settleTeammateRig()
})

const K = personWorkspaceKey({ folderWorkspaceId: 'home-folder', ...TEAMMATE })
const HOME = 'folder:home-folder'

it('reads a teammate a file whose content is exactly a person key as it is written', async () => {
  const r = await rig()
  const theirs = personWorkspaceKey({
    folderWorkspaceId: r.workspace.slice('folder:'.length),
    ...TEAMMATE
  })
  await writeFile(join(root, 'key.txt'), theirs)

  const read = await r.call('mate-desk', 'files.read', {
    worktree: `id:${r.workspace}`,
    relativePath: 'key.txt'
  })

  expect(read).toMatchObject({ content: theirs, byteLength: Buffer.byteLength(theirs) })
})

it('maps workspace-id fields and workspace-keyed maps, and no other string or key', () => {
  const reply = {
    worktreeId: K,
    worktree: K,
    homeWorkspaceId: K,
    worktreeIds: [K],
    tabsByWorktree: { [K]: [{ title: K }] },
    unifiedTabs: { [K]: [] },
    content: K,
    name: K,
    labels: { [K]: K },
    ptyId: `${K}@@serve-1`
  }

  expect(toWireWorkspaces(reply)).toEqual({
    worktreeId: HOME,
    worktree: HOME,
    homeWorkspaceId: HOME,
    worktreeIds: [HOME],
    tabsByWorktree: { [HOME]: [{ title: K }] },
    unifiedTabs: { [HOME]: [] },
    content: K,
    name: K,
    labels: { [K]: K },
    ptyId: `${K}@@serve-1`
  })
  const untouched = { content: K, rows: [{ name: K }] }
  expect(toWireWorkspaces(untouched)).toBe(untouched)
})

it('names a teammate’s workspace by its Home to a plugin hook, and leaves the tool’s input as it is', async () => {
  const seen: unknown[] = []
  setPluginHookRunner({
    wants: (event) => event === 'agent.tool.before',
    run: async (_event, payload) => {
      seen.push(payload)
      return { kind: 'continue', payload }
    }
  })

  await runPluginHook('agent.tool.before', PLUGIN_HOOK_SPECS['agent.tool.before'].payload, {
    agent: 'claude',
    workspaceId: K,
    tool: 'Bash',
    input: { command: K }
  })

  expect(seen).toEqual([
    { agent: 'claude', workspaceId: HOME, tool: 'Bash', input: { command: K } }
  ])
})
