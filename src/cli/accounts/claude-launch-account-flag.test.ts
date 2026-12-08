import { expect, it } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { withClaudeAccountIdArgs } from './claude-account-id-args'
import { readClaudeLaunchAccountFlag } from './claude-launch-account-flag'

// No Claude account is saved any more: the one the launch used was removed after it started.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveClaudeAccountId calls only accounts.list, which this stub answers.
const client = {
  call: async () => ({ result: { claude: { accounts: [] }, codex: { accounts: [] } } })
} as unknown as RuntimeClient

it('replays a launch by the account id it sent, even after that account is removed', async () => {
  const replay = new Map<string, string | boolean>([
    ['account', 'account-id-1'],
    ['retry-launch', 'operation-1']
  ])
  await expect(readClaudeLaunchAccountFlag(replay, client)).resolves.toBe('account-id-1')
  const fresh = new Map<string, string | boolean>([['account', 'account-id-1']])
  await expect(readClaudeLaunchAccountFlag(fresh, client)).rejects.toThrow()
})

it('prints the recovery command with the resolved id, not the label typed', () => {
  expect(
    withClaudeAccountIdArgs(
      ['worktree', 'create', '--account', 'Work', '--agent', 'claude'],
      'id-1'
    )
  ).toEqual(['worktree', 'create', '--account', 'id-1', '--agent', 'claude'])
  expect(withClaudeAccountIdArgs(['--account=Work'], 'id-1')).toEqual(['--account=id-1'])
})
