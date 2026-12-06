// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { GitHubIntegrationCard } from './cli-source-control-integration-cards'

type CardHost = { target: RuntimeClientTarget; followsWorkspace: boolean }

const mocks = vi.hoisted(() => {
  const card: { host: CardHost | null } = { host: null }
  return { card }
})

vi.mock('./source-control-preflight-card-status', () => ({
  usePreflightCardStatuses: () => ({
    statuses: {
      ghStatus: 'connected',
      glabStatus: 'checking',
      bitbucketStatus: 'checking',
      bitbucketAccount: null,
      azureDevOpsStatus: 'checking',
      azureDevOpsAccount: null,
      azureDevOpsBaseUrl: null,
      giteaStatus: 'checking',
      giteaAccount: null,
      giteaBaseUrl: null,
      giteaTokenConfigured: false
    },
    unavailable: false,
    host: mocks.card.host,
    refresh: vi.fn()
  })
}))

const REMOTE = { kind: 'environment' as const, environmentId: 'paired-server' }
const REMOTE_SCOPE = /owned by this remote server/i
const LOCAL_SCOPE = /owned by this desktop client/i

function renderCard(): void {
  render(
    <TooltipProvider>
      <GitHubIntegrationCard />
    </TooltipProvider>
  )
}

describe('CLI integration cards name the host their status came from', () => {
  afterEach(() => {
    cleanup()
    mocks.card.host = null
  })

  it('labels a paired-server answer with that server, not this desktop', () => {
    mocks.card.host = { target: REMOTE, followsWorkspace: true }

    renderCard()

    expect(screen.getAllByText(REMOTE_SCOPE).length).toBeGreaterThan(0)
    expect(screen.queryByText(LOCAL_SCOPE)).toBeNull()
  })

  it('labels a local answer with this desktop', () => {
    mocks.card.host = { target: { kind: 'local' }, followsWorkspace: false }

    renderCard()

    expect(screen.getAllByText(LOCAL_SCOPE).length).toBeGreaterThan(0)
    expect(screen.queryByText(REMOTE_SCOPE)).toBeNull()
  })
})
