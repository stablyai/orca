import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { upsertProjectTrustContent } from '../codex/trust/toml/config-toml-project-trust'
import {
  structuredChatWorkspaceTrustDecision,
  applyStructuredChatWorkspaceTrust
} from '../agent-launch/trust/agent-workspace-trust-spawn'
import { codexStructuredPermissionPolicy } from '../../shared/agent-launch/permissions/codex-permission-policy'

// Only the publication port is replaced. The host's worker, account and global
// configuration are never opened. Each write goes to one fixture TOML.
const trust = vi.hoisted(() => vi.fn())
vi.mock('../agent-launch/trust/agent-workspace-trust', () => ({ applyAgentWorkspaceTrust: trust }))
it('never pre-trusts the group target D opted out of global trust, preserving Codex Ask', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'trust-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'D'),
    config = join(root, 'fictional.toml')
  mkdirSync(path)
  const id = `D::${path}::workspace:${randomUUID()}`
  const policy = {
    getRepo: vi.fn((key: string) =>
      key === 'D' ? { agentWorkspaceTrust: 'agent-asks' as const } : undefined
    )
  }
  const initial = '# isolated fixture\n'
  writeFileSync(config, initial)
  trust.mockImplementation(async (_preset: string, cwd: string) => {
    writeFileSync(config, upsertProjectTrustContent(readFileSync(config, 'utf8'), cwd, 'trusted'))
  })
  const direct = structuredChatWorkspaceTrustDecision(
    { workspaceKind: 'git-worktree', workspaceId: id },
    policy
  )
  const bound = structuredChatWorkspaceTrustDecision(
    { workspaceKind: 'folder', workspaceId: `folder:${randomUUID()}` },
    policy,
    id
  )
  for (const [label, decision] of [
    ['explicit', direct],
    ['group', bound]
  ] as const) {
    const before = readFileSync(config, 'utf8')
    await applyStructuredChatWorkspaceTrust('codex', {
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: decision,
      launchEnv: {},
      workspacePath: path,
      wslDistro: null
    })
    const after = readFileSync(config, 'utf8')
    const mode = codexStructuredPermissionPolicy('ask')
    console.log(label, decision, JSON.stringify({ before, after, mode }))
    expect(after).toEqual(before)
    expect(mode).toEqual({
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      approvalsReviewer: 'user'
    })
  }
  expect(policy.getRepo.mock.calls).toEqual([['D'], ['D']])
  expect(trust).not.toHaveBeenCalled()
})
