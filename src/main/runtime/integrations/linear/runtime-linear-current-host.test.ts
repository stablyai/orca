import { expect, it } from 'vitest'
import { RuntimeLinearCommandBase } from './runtime-linear-command-base'

const row = (hostId: string | undefined, linkedLinearIssue: string, path = process.cwd()) => ({
  id: `${hostId}::${path}`,
  path,
  hostId,
  linkedLinearIssue,
  linkedLinearIssueWorkspaceId: 'workspace-1'
})

async function currentIssue(rows: ReturnType<typeof row>[]) {
  const commands = new RuntimeLinearCommandBase({
    runtimeAvailable: () => true,
    showTerminal: () => Promise.reject(new Error('unused')),
    resolveWorkspaceSelector: () => Promise.reject(new Error('unused')),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolving the current issue reads only these worktree fields.
    listResolvedWorktrees: async () => rows as never,
    setWorktreeMeta: () => {},
    emitClientEvent: () => {}
  })
  return commands.linearResolveCurrentIssue({ remote: false, cwd: process.cwd() }).then(
    ({ identifier }) => identifier,
    (error) => error.code
  )
}

it('never writes to the issue of another host whose checkout has the same path', async () => {
  const remote = row('ssh:build-mac', 'ENG-202')
  expect(await currentIssue([remote, row('local', 'ENG-101')])).toBe('ENG-101')
  expect(await currentIssue([remote])).toBe('linear_issue_required')
})
