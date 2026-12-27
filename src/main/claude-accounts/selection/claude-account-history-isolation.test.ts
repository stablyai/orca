import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  CLAUDE_HISTORY_NOT_SHARED_MESSAGE,
  CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE
} from '#shared/agent-accounts/claude/claude-history-isolation-result'
import { shareClaudeProfileHistory } from '../profiles/setup/claude-profile-history'
import { separateClaudeProfileHistory } from '../profiles/setup/claude-profile-history-separation'
import { setClaudeAccountHistoryIsolated } from './claude-account-history-isolation'

type Deps = Parameters<typeof setClaudeAccountHistoryIsolated>[0]

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('says which failed share already moved conversations out of the separate history', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-isolation-rollback-'))
  const profileHome = join(root, 'claude-profiles', 'a1', 'home')
  mkdirSync(join(profileHome, 'projects'), { recursive: true })
  // A file where the transcripts folder goes cannot become a link, so sharing always fails.
  writeFileSync(join(profileHome, 'transcripts'), '')
  let settings: { claudeManagedAccounts: { id: string; historyIsolated?: true }[] } = {
    claudeManagedAccounts: [{ id: 'a1', historyIsolated: true }]
  }
  const account = () => settings.claudeManagedAccounts[0]
  const fakes = {
    store: { getSettings: () => settings },
    selection: {
      requireAccount: account,
      saveSettings: (next: typeof settings) => (settings = next),
      list: () => ({})
    },
    runtimeAuth: {
      router: { systemDefaultHome: () => join(root, '.claude'), accountHome: () => profileHome },
      prepareAccountFolder: async () => {
        const args = { profileHome, userHome: root }
        await (account().historyIsolated
          ? separateClaudeProfileHistory(args)
          : shareClaudeProfileHistory(args))
        return { readPath: profileHome }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fakes cover every member this function reads.
  const share = () => setClaudeAccountHistoryIsolated(fakes as unknown as Deps, 'a1', false)

  await expect(share()).rejects.toThrow(CLAUDE_HISTORY_NOT_SHARED_MESSAGE)
  writeFileSync(join(profileHome, 'projects', 'chat.jsonl'), 'own')
  await expect(share()).rejects.toThrow(CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE)
  expect(account().historyIsolated).toBe(true)
  expect(existsSync(join(root, '.claude', 'projects', 'chat.jsonl'))).toBe(true)
})
