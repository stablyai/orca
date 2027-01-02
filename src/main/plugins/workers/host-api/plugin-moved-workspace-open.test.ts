import { expect, it } from 'vitest'
import type { PluginHostServices } from './plugin-host-method-bindings'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import { PLUGIN_WORKSPACE_ACTION_HANDLERS } from './plugin-host-workspace-method-bindings'

const OLD_PATH = '\\\\wsl.localhost\\Ubuntu\\app'
const OLD_ROW = { id: `r1::${OLD_PATH}`, path: OLD_PATH, hostId: 'local' }

/** What `workspace.open` did for an id from before a move, with the desktop's old row still there. */
async function open(
  workspaceId: string,
  movedTo: { environmentId: string | null } | null,
  row: { id: string; path: string; hostId: string } | null = OLD_ROW
) {
  const did: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspace.open reads only these three members.
  const services = {
    runtimeRpc: async (method: string, params: { worktree: string }) => {
      if (method === 'worktree.show') {
        if (!row) {
          throw new Error('runtime_unavailable')
        }
        return { worktree: { ...row, repoId: 'r1', instanceId: 'i1' } }
      }
      did.push(`${method} ${params.worktree}`)
      return {}
    },
    wslHosts: {
      list: async () => [{ environmentId: 'wsl:Ubuntu', running: true }],
      movedTo: async () => movedTo
    },
    renderer: {
      waitForWslHostWorkspace: async () => {},
      openWslHostWorkspace: async (id: string) => void did.push(`window ${id}`)
    }
  } as unknown as PluginHostServices
  const call = PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.open'].prepare({ workspaceId })
  if (!call.ok) {
    throw new Error(call.issue)
  }
  await call
    .execute({ pluginId: 'p', surface: 'worker', services, scope: UNSCOPED_PLUGIN_HOST_CALL })
    .catch((error: unknown) => did.push(String(error)))
  return did
}

it('opens an id from before a recorded move on the host, never the row left on the desktop', async () => {
  const old = 'identity:wt2:local:i1'
  expect(await open(old, { environmentId: 'wsl:Ubuntu' })).toEqual([
    'window identity:wt2:runtime%3Awsl%253AUbuntu:i1'
  ])
  expect(await open(old, { environmentId: null })).toEqual([
    expect.stringContaining('no workspace has this id')
  ])
  expect(await open(old, null)).toEqual([`worktree.activate ${old}`])
  // A lookup that failed can't tell, so nothing opens.
  expect(await open(old, { environmentId: 'wsl:Ubuntu' }, null)).toEqual([
    expect.stringContaining('cannot run workspace actions now')
  ])
})

it('leaves an SSH workspace alone when its project shares the id of a moved local one', async () => {
  const ssh = 'identity:wt2:ssh%3Abox:i1'
  const row = { id: 'r1::/srv/app', path: '/srv/app', hostId: 'ssh:box' }
  expect(await open(ssh, { environmentId: 'wsl:Ubuntu' }, row)).toEqual([
    `worktree.activate ${ssh}`
  ])
})
