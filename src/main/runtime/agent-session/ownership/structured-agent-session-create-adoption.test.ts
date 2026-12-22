import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { encodeClaudeProjectPaths } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { CLAUDE_CLI_CONVERSATIONS } from '../../../claude/claude-cli-conversations'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { provisionClaudeAccountProfile } from '../../../claude-accounts/profiles/setup/claude-profile-setup'
import { resolveStructuredAgentSessionAdoptionForCreate } from './structured-agent-session-create-adoption'

let root = ''

afterEach(() => {
  installClaudeProfileRouter(undefined)
  vi.unstubAllEnvs()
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

const ACCOUNT = {
  id: 'acct-b',
  email: 'b@example.test',
  managedAuthPath: '',
  authMethod: 'subscription-oauth' as const,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
}

it.each(['link missing', 'setup still running', 'setup too slow'] as const)(
  'takes over shared history before the selected account is linked to it: %s',
  async (state) => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'claude-adoption-unlinked-')))
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    const repo = join(root, 'repo')
    mkdirSync(repo)
    const shared = join(root, '.claude')
    const bucket = join(shared, 'projects', encodeClaudeProjectPaths(repo)[0])
    mkdirSync(bucket, { recursive: true })
    const providerSessionId = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
    writeFileSync(join(bucket, `${providerSessionId}.jsonl`), '{}\n')
    let finishSetup = () => {}
    const setupGate =
      state === 'link missing'
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            finishSetup = resolve
          })
    const router = new ClaudeProfileRouter({
      getSettings: () => ({
        claudeManagedAccounts: [ACCOUNT],
        activeClaudeManagedAccountId: ACCOUNT.id,
        disabledTuiAgents: [],
        agentStatusHooksEnabled: false
      }),
      dataRoot: join(root, 'data'),
      userHome: root,
      env: {},
      runSetup: async (args) => {
        await setupGate
        return provisionClaudeAccountProfile({ ...args, installHooks: null })
      }
    })
    installClaudeProfileRouter(router)
    const selected = router.accountHome(ACCOUNT.id)
    if (state === 'link missing') {
      await router.prepareLaunch()
      rmSync(join(selected, 'projects'))
      mkdirSync(join(selected, 'projects'))
    } else {
      router.publish()
    }
    const { transcriptImport } = CLAUDE_CLI_CONVERSATIONS
    if (!transcriptImport) {
      throw new Error('Claude registers a transcript importer')
    }
    const adopted = resolveStructuredAgentSessionAdoptionForCreate({
      settings: {},
      agent: 'claude',
      transcriptImport,
      providerSessionId,
      selectedAccountHome: { variable: 'CLAUDE_CONFIG_DIR', path: selected },
      launchEnv: {},
      workspaceCwd: repo,
      conversationName: 'Saved conversation'
    })
    if (state === 'setup still running') {
      setTimeout(finishSetup, 200)
    }
    // Too slow to answer: the chat opens as found, and its launch gives the verdict.
    await expect(adopted).resolves.toMatchObject({
      accountHome: { path: state === 'setup too slow' ? shared : selected }
    })
    finishSetup()
    await router.prepareLaunch()
  },
  15_000
)
