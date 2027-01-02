import * as z from 'zod'
import { defineRpcOperation, runRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { decodeAccountsSnapshot } from '../../accounts/accounts-snapshot'
import { getCodexAccountDisplayLabel } from '../../../../src/shared/agent-accounts/codex-account-display-label'
import {
  agentAccountPinField,
  pickAgentAccountPins,
  type AgentAccountPinAgent,
  type AgentAccountPins
} from '../../../../src/shared/agent-accounts/agent-account-pin'
import { parseWslUncPath } from '../../../../src/shared/file-access/wsl-paths'
import { folderIdOfSelector } from '../../../../src/shared/workspace/identity/workspace-scope'

const pinsSchema = z.looseObject({
  claudeAccountId: z.string().optional().catch(undefined),
  codexAccountId: z.string().optional().catch(undefined)
})

const workspaceRead = defineRpcOperation({
  name: 'worktree.account-pins',
  method: 'worktree.show',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'workspace',
    z.looseObject({
      worktree: pinsSchema.extend({
        repoId: z.string(),
        path: z.string(),
        hostId: z.string().optional().catch(undefined)
      })
    })
  )
})

// repo.show refuses phones; repo.list serves them the same rows.
const repoRead = defineRpcOperation({
  name: 'repo.account-pins',
  method: 'repo.list',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'repos',
    z.looseObject({
      repos: z.array(
        pinsSchema.extend({
          id: z.string(),
          connectionId: z.string().nullable().optional().catch(undefined)
        })
      )
    })
  )
})

const accountsRead = defineRpcOperation({
  name: 'accounts.account-pin-choices',
  method: 'accounts.list',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('accounts', z.unknown())
})

const workspacePinWrite = defineRpcOperation({
  name: 'worktree.set-account-pin',
  method: 'worktree.set',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('workspace-pinned', z.unknown())
})

const projectPinWrite = defineRpcOperation({
  name: 'repo.set-account-pin',
  method: 'repo.update',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('project-pinned', z.unknown())
})

export type WorkspaceAccountChoice = { id: string; label: string }

/** What the workspace's Account sheet shows: each agent's saved host accounts and both pins. */
export type WorkspaceAccountState = {
  workspace: AgentAccountPins
  /** Null when the host no longer lists the workspace's project. */
  project: { repoId: string; pins: AgentAccountPins } | null
  choices: Record<AgentAccountPinAgent, WorkspaceAccountChoice[]>
  active: Record<AgentAccountPinAgent, string | null>
}

/** Null when pins cannot apply: SSH hosts run their own sign-in, WSL ones their distro's. */
export async function readWorkspaceAccountState(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<WorkspaceAccountState | null> {
  // Phones cannot write a folder workspace (folderWorkspace.update refuses them), so it offers no pin.
  if (folderIdOfSelector(worktreeId) !== undefined) {
    return null
  }
  const [{ worktree }, accounts, { repos }] = await Promise.all([
    runRpcOperation(client, workspaceRead, { worktree: `id:${worktreeId}` }),
    runRpcOperation(client, accountsRead, {}),
    runRpcOperation(client, repoRead, {})
  ])
  if (parseWslUncPath(worktree.path) || worktree.hostId?.startsWith('ssh:')) {
    return null
  }
  const repo = repos.find((entry) => entry.id === worktree.repoId) ?? null
  if (repo?.connectionId) {
    return null
  }
  const snapshot = decodeAccountsSnapshot(accounts)
  const claude = snapshot.claude.accounts.filter((account) => account.managedAuthRuntime !== 'wsl')
  const codex = snapshot.codex.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
  return {
    workspace: pickAgentAccountPins(worktree),
    project: repo ? { repoId: repo.id, pins: pickAgentAccountPins(repo) } : null,
    choices: {
      claude: claude.map((account) => ({
        id: account.id,
        label: account.displayName?.trim() || account.email
      })),
      codex: codex.map((account) => ({
        id: account.id,
        label: getCodexAccountDisplayLabel(account, codex)
      }))
    },
    active: {
      claude:
        snapshot.claude.activeAccountIdsByRuntime?.host ?? snapshot.claude.activeAccountId ?? null,
      codex:
        snapshot.codex.activeAccountIdsByRuntime?.host ?? snapshot.codex.activeAccountId ?? null
    }
  }
}

/** Saves one agent's account on the workspace (or its project); null clears it so it inherits. */
export async function writeAccountPin(
  client: UnvalidatedRpcRequestPort,
  target: { kind: 'workspace'; worktreeId: string } | { kind: 'project'; repoId: string },
  agent: AgentAccountPinAgent,
  accountId: string | null
): Promise<void> {
  const pin = { [agentAccountPinField(agent)]: accountId }
  if (target.kind === 'project') {
    await runRpcOperation(client, projectPinWrite, { repo: `id:${target.repoId}`, updates: pin })
    return
  }
  await runRpcOperation(client, workspacePinWrite, { worktree: `id:${target.worktreeId}`, ...pin })
}
