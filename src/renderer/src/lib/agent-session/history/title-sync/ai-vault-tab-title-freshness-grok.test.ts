import { describe, expect, it } from 'vitest'
import {
  AI_VAULT_GROK_SESSION_TITLES_RUNTIME_CAPABILITY,
  AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY
} from '#shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  changedTitleRefreshHosts,
  supportsAiVaultTitleRequest
} from './ai-vault-tab-title-freshness'
import type { AiVaultTitleRequest } from './ai-vault-tab-title-requests'

function makeStatuses(environmentId: string, capabilities: RuntimeCapability[]): RuntimeStatuses {
  const entry: RuntimeEnvironmentStatus = {
    checkedAt: 1,
    status: {
      runtimeId: environmentId,
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: 1,
      liveTabCount: 1,
      liveLeafCount: 1,
      capabilities
    }
  }
  return new Map([[environmentId, entry]])
}

function makeGrokRequest(
  executionHostId: AiVaultTitleRequest['executionHostId']
): AiVaultTitleRequest {
  return {
    agent: 'grok',
    executionHostId,
    providerSession: { key: 'session_id', id: 'grok-session-1' },
    refresh: true,
    tabId: 'tab-1',
    paneKey: 'tab-1:leaf-1',
    worktreeId: 'wt-1'
  }
}

describe('grok paired-host session title capability gating', () => {
  it('allows local grok requests and gates paired hosts on aiVault.grok-session-titles.v1', () => {
    const emptyStatuses: RuntimeStatuses = new Map()
    const olderHost = makeStatuses('env-1', [AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY])
    const updatedHost = makeStatuses('env-1', [
      AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY,
      AI_VAULT_GROK_SESSION_TITLES_RUNTIME_CAPABILITY
    ])

    expect(supportsAiVaultTitleRequest(emptyStatuses, makeGrokRequest('local'))).toBe(true)
    expect(supportsAiVaultTitleRequest(olderHost, makeGrokRequest('runtime:env-1'))).toBe(false)
    expect(supportsAiVaultTitleRequest(updatedHost, makeGrokRequest('runtime:env-1'))).toBe(true)
    expect(changedTitleRefreshHosts(updatedHost, olderHost)).toEqual(new Set(['runtime:env-1']))
  })
})
