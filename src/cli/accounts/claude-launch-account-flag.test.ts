import { expect, it } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { withClaudeAccountIdArgs } from './claude-account-id-args'
import { parseArgs } from '../arguments/args'

const COMMANDS = [['worktree', 'create']]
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
  const typed = ['worktree', 'create', '--account', 'Work', '--agent', 'claude']
  const recovery = withClaudeAccountIdArgs(typed, 'id-1')
  expect(recovery).toEqual([...typed, '--account=id-1'])
  expect(parseArgs(recovery, COMMANDS).flags.get('account')).toBe('id-1')
  expect(
    parseArgs(
      withClaudeAccountIdArgs(['worktree', 'create', '--account=Work'], 'id-1'),
      COMMANDS
    ).flags.get('account')
  ).toBe('id-1')
})

it('replays the command and its options however the typed --account was placed', () => {
  for (const typed of [
    // A --account followed by another option takes no value.
    ['worktree', 'create', '--account', '--agent', 'claude', '--account', 'Work'],
    // A --account right before the command path takes no value either.
    ['--account', 'worktree', 'create', '--agent', 'claude', '--account', 'Work'],
    // A valueless --account before a typed --account= keeps it valueless: no token shifts.
    ['worktree', '--account', '--account=Work', 'create', '--agent', 'claude']
  ]) {
    const parsed = parseArgs(withClaudeAccountIdArgs(typed, 'id-1'), COMMANDS)
    expect(parsed.commandPath).toEqual(['worktree', 'create'])
    expect(parsed.flags.get('agent')).toBe('claude')
    expect(parsed.flags.get('account')).toBe('id-1')
  }
})

it('replays by the id it sent even when another account now has that id as its label', async () => {
  const sentId = '0f8c1b2a-3d4e-4f50-8a6b-7c8d9e0f1a2b'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveClaudeAccountId calls only accounts.list, which this stub answers.
  const relabeled = {
    call: async () => ({
      result: {
        claude: {
          accounts: [{ id: 'account-id-2', email: 'two@example.test', displayName: sentId }]
        },
        codex: { accounts: [] }
      }
    })
  } as unknown as RuntimeClient
  const replay = new Map<string, string | boolean>([
    ['account', sentId],
    ['retry-request', 'request-1']
  ])
  await expect(readClaudeLaunchAccountFlag(replay, relabeled)).resolves.toBe(sentId)
})
