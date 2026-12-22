import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { encodeClaudeProjectPaths } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { CLAUDE_CLI_CONVERSATIONS } from '../../../claude/claude-cli-conversations'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { resolveStructuredAgentSessionAdoptionForCreate } from './structured-agent-session-create-adoption'

let root = ''

afterEach(() => {
  installClaudeProfileRouter(undefined)
  rmSync(root, { recursive: true, force: true })
})

it('takes over a Claude conversation only where the selected account can read it', async () => {
  root = mkdtempSync(join(tmpdir(), 'claude-adoption-account-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const selected = join(root, 'selected')
  const other = join(root, 'data', 'claude-profiles', 'other', 'home')
  const bucket = join(other, 'projects', encodeClaudeProjectPaths(realpathSync.native(repo))[0])
  mkdirSync(selected)
  mkdirSync(bucket, { recursive: true })
  const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
  writeFileSync(join(bucket, `${providerSessionId}.jsonl`), '{}\n')
  installClaudeProfileRouter(
    new ClaudeProfileRouter({
      getSettings: () => ({
        claudeManagedAccounts: [],
        activeClaudeManagedAccountId: null,
        disabledTuiAgents: [],
        agentStatusHooksEnabled: false
      }),
      dataRoot: join(root, 'data'),
      userHome: root,
      env: { CLAUDE_CONFIG_DIR: selected }
    })
  )
  const { transcriptImport } = CLAUDE_CLI_CONVERSATIONS
  if (!transcriptImport) {
    throw new Error('Claude registers a transcript importer')
  }
  const adopt = () =>
    resolveStructuredAgentSessionAdoptionForCreate({
      settings: {},
      agent: 'claude',
      transcriptImport,
      providerSessionId,
      selectedAccountHome: { variable: 'CLAUDE_CONFIG_DIR', path: selected },
      launchEnv: {},
      workspaceCwd: repo,
      conversationName: 'Saved conversation'
    })

  await expect(adopt()).rejects.toMatchObject({
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'historyInOtherAccount' }
    }
  })

  // Accounts normally share one history folder through a link.
  symlinkSync(join(other, 'projects'), join(selected, 'projects'), 'junction')
  await expect(adopt()).resolves.toMatchObject({ accountHome: { path: selected } })
})
