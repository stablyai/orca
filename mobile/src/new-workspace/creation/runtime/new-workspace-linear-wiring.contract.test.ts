import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

it('returns the Linear workspace scope from the hook and passes it to the source drawer', () => {
  const hook = read('./use-new-workspace-runtime-context.ts')
  // The hook's returned object, not only its local state, must carry the scope.
  const result = hook.slice(hook.lastIndexOf('return {'))
  expect(result).toMatch(/linearWorkspaceId,/)
  const modal = read('../modal/NewWorktreeModal.tsx')
  expect(modal).toContain('linearWorkspaceId={runtime.linearWorkspaceId}')
  const drawers = read('../modal/NewWorktreeModalDrawers.tsx')
  expect(drawers).toContain('linearWorkspaceId={props.linearWorkspaceId}')
})
