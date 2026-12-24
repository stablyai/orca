import { afterEach, describe, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  closeMobileNativeChatTabDraft,
  readMobileNativeChatDraftEditGeneration
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from '../../session/native-chat/conversation/mobile-native-chat-scope-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createWorkspaceFromComposerSource,
  resolveComposerSelectionBase
} from './source-workspace-create'

const TASK_URL = 'https://github.com/stablyai/orca/issues/57398'
const HOST_ID = 'host-pi'

afterEach(() => {
  const scope = mobileNativeChatScopeKey(HOST_ID, 'wt-pi', 'agent-session:sess-pi')
  if (scope) {
    closeMobileNativeChatTabDraft(scope)
  }
})

const workItemSelection = {
  kind: 'work-item' as const,
  item: {
    provider: 'github' as const,
    type: 'issue' as const,
    repoId: 'repo-1',
    number: 57398,
    title: 'Open ChatUI for task workspaces',
    url: TASK_URL
  }
}

describe('createWorkspaceFromComposerSource work-item launch routing', () => {
  it('routes task-backed creates through agent.launchReplay when the host advertises draft-prompt support', async () => {
    const calls: { method: string; params: unknown }[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params) => {
        calls.push({ method, params })
        return {
          id: 'rpc-1',
          ok: true,
          result: {
            worktreeId: 'wt-pi',
            outcome: {
              kind: 'structured',
              sessionId: 'sess-pi',
              handle: 'structured-agent-session-sess-pi',
              tabId: 'structured-agent-session-sess-pi'
            },
            receipt: {
              mode: 'structured',
              preferred: 'structured',
              reason: 'user_default',
              detail: 'Started a structured chat session.'
            },
            prompt: { delivery: 'draft', outcome: 'not-delivered' }
          }
        }
      }
    }

    const result = await createWorkspaceFromComposerSource({
      client,
      hostId: HOST_ID,
      selection: workItemSelection,
      targetRepoId: 'repo-1',
      setupDecision: 'inherit',
      agent: { choice: 'pi' },
      workspaceName: undefined,
      nameIsAutoManaged: true,
      note: undefined,
      worktreeCreateIdempotency: false,
      agentLaunchSupported: {
        replay: true,
        reportsSetupTrustMismatch: true,
        supportsDraftPrompt: true
      }
    })

    expect(result).toEqual({
      worktreeId: 'wt-pi',
      name: 'Open ChatUI for task workspaces',
      structuredTabId: 'agent-session:sess-pi'
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe('agent.launchReplay')
    expect(calls[0]?.params).toMatchObject({
      agent: 'pi',
      prompt: { text: TASK_URL, delivery: 'draft' },
      target: {
        kind: 'create-worktree',
        create: {
          repo: 'id:repo-1',
          linkedIssue: 57398,
          displayName: 'Open ChatUI for task workspaces'
        }
      }
    })
    const params = calls[0]?.params
    const createPayload =
      params &&
      typeof params === 'object' &&
      'target' in params &&
      params.target &&
      typeof params.target === 'object' &&
      'create' in params.target
        ? params.target.create
        : null
    expect(createPayload).not.toHaveProperty('startupDraft')
    expect(createPayload).not.toHaveProperty('startupAgent')
    const scope = mobileNativeChatScopeKey(HOST_ID, 'wt-pi', 'agent-session:sess-pi')
    expect(readMobileNativeChatDraftEditGeneration(scope ?? '')).toBe(1)
  })

  it('keeps legacy worktree.create with startupDraft on hosts that lack draft-prompt capability', async () => {
    const calls: { method: string; params: unknown }[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params) => {
        calls.push({ method, params })
        return {
          id: 'rpc-1',
          ok: true,
          result: { worktree: { id: 'wt-legacy', displayName: 'Open ChatUI for task workspaces' } }
        }
      }
    }

    const result = await createWorkspaceFromComposerSource({
      client,
      hostId: HOST_ID,
      selection: workItemSelection,
      targetRepoId: 'repo-1',
      setupDecision: 'inherit',
      agent: { choice: 'pi' },
      workspaceName: undefined,
      nameIsAutoManaged: true,
      note: undefined,
      worktreeCreateIdempotency: false,
      agentLaunchSupported: {
        replay: true,
        reportsSetupTrustMismatch: true,
        supportsDraftPrompt: false
      }
    })

    expect(result).toEqual({
      worktreeId: 'wt-legacy',
      name: 'Open ChatUI for task workspaces'
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe('worktree.create')
    expect(calls[0]?.params).toMatchObject({
      repo: 'id:repo-1',
      linkedIssue: 57398,
      createdWithAgent: 'pi',
      startupDraft: TASK_URL
    })
  })
})

describe('resolveComposerSelectionBase', () => {
  it.each([
    { provider: 'github' as const, type: 'pr' as const },
    { provider: 'gitlab' as const, type: 'mr' as const }
  ])('rejects when the $type cannot be resolved', async (review) => {
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async () => ({
        id: 'rpc-1',
        ok: true,
        result: { error: 'Failed to fetch the branch.' }
      })
    }
    const selection = {
      ...workItemSelection,
      item: { ...workItemSelection.item, ...review }
    }

    await expect(resolveComposerSelectionBase(client, selection, 'repo-1')).rejects.toThrow(
      'Failed to fetch the branch.'
    )
  })
})
