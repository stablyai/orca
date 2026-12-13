import { afterEach, expect, it, vi } from 'vitest'
import { WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY } from '../../shared/workspace-attachments/workspace-attachment-capabilities'
import type { HandlerContext } from '../dispatch/dispatch'
import { REFERENCE_HANDLERS } from './reference'

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

const LINKED_KEY = 'github:pr:acme/api#1'
const LINKED_REFERENCE = {
  key: LINKED_KEY,
  selected: false,
  provider: 'github',
  type: 'pr',
  number: 1,
  url: 'https://github.com/acme/api/pull/1',
  title: 'Fix the thing'
}

function runReferenceRemove(references: unknown[]) {
  const call = vi.fn(async (method: string) => {
    if (method === 'status.get') {
      return { result: { capabilities: [WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY] } }
    }
    return {
      result: {
        worktree: { id: 'wt1', kind: 'worktree', name: 'api', repo: 'acme/api' },
        references
      }
    }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const flags = new Map<string, string | boolean>([
    ['worktree', 'name:api'],
    ['key', LINKED_KEY]
  ])
  const run = REFERENCE_HANDLERS['reference remove']({
    flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: false
  })
  const output = () => log.mock.calls.map((args) => String(args[0])).join('\n')
  return { run, call, output }
}

it('exits non-zero when reference remove unlinks nothing', async () => {
  const { run, call, output } = runReferenceRemove([])
  await run

  expect(process.exitCode).toBe(1)
  expect(call).not.toHaveBeenCalledWith('worktree.set', expect.anything())
  expect(output()).toContain('not_linked')
})

it('keeps exit zero when the linked reference was removed', async () => {
  const { run, call } = runReferenceRemove([LINKED_REFERENCE])
  await run

  expect(process.exitCode).toBeUndefined()
  expect(call).toHaveBeenCalledWith('worktree.set', expect.objectContaining({ worktree: 'id:wt1' }))
})
