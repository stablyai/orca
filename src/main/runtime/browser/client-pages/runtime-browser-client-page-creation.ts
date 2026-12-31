import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import { browserNetworkExecutionHostKey } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry'
import type { RuntimeBrowserClientPlacement } from '#shared/browser/client-hosting/runtime-browser-placement'

type RuntimeBrowserClientPageAuthority = Pick<
  BrowserHostLeaseRegistry,
  'authorityRuntimeId' | 'authorityEpoch' | 'createClientPage' | 'issueClientPageCommand'
>

type RuntimeBrowserClientPageCreation = {
  browserPageId: string
  browserHostClientId: string
  pairedDeviceId: string
  browserProfileId: string
  executionHost: BrowserNetworkExecutionHost
  workspaceId?: string
  signal?: AbortSignal
  committed?(placement: RuntimeBrowserClientPlacement): void
}

type RuntimeBrowserClientPageNavigation = {
  browserPageId: string
  placement: RuntimeBrowserClientPlacement
  url: string
}

type RuntimeBrowserClientPageRetirement = {
  browserPageId: string
  placement: RuntimeBrowserClientPlacement
  pairedDeviceId?: string
}

export async function createRuntimeBrowserClientPage(
  authority: RuntimeBrowserClientPageAuthority,
  input: RuntimeBrowserClientPageCreation
): Promise<{ browserPageId: string; placement: RuntimeBrowserClientPlacement }> {
  const placement = await authority.createClientPage({
    browserPageId: input.browserPageId,
    browserHostClientId: input.browserHostClientId,
    pairedDeviceId: input.pairedDeviceId,
    browserProfileId: input.browserProfileId,
    executionHostKey: browserNetworkExecutionHostKey(input.executionHost),
    requiredCapabilities: [BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY],
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.committed ? { committed: input.committed } : {}),
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {})
  })
  return { browserPageId: input.browserPageId, placement }
}

export async function navigateRuntimeBrowserClientPage(
  authority: RuntimeBrowserClientPageAuthority,
  input: RuntimeBrowserClientPageNavigation
): Promise<void> {
  const issued = authority.issueClientPageCommand(
    {
      authorityRuntimeId: authority.authorityRuntimeId,
      authorityEpoch: authority.authorityEpoch,
      browserPageId: input.browserPageId,
      browserHostClientId: input.placement.browserHostClientId,
      browserHostGeneration: input.placement.browserHostGeneration,
      pageHostGeneration: input.placement.pageHostGeneration
    },
    { type: 'navigate', url: input.url }
  )
  const result = await issued.result
  if (result.status === 'failed') {
    throw new Error(result.errorCode)
  }
}

export function startCloseRuntimeBrowserClientPage(
  authority: Pick<
    BrowserHostLeaseRegistry,
    'authorityRuntimeId' | 'authorityEpoch' | 'closeClientPage'
  >,
  input: RuntimeBrowserClientPageRetirement
): Promise<void> | null {
  return authority.closeClientPage(
    {
      authorityRuntimeId: authority.authorityRuntimeId,
      authorityEpoch: authority.authorityEpoch,
      browserPageId: input.browserPageId,
      browserHostClientId: input.placement.browserHostClientId,
      browserHostGeneration: input.placement.browserHostGeneration,
      pageHostGeneration: input.placement.pageHostGeneration
    },
    input.pairedDeviceId
  )
}

export async function closeRuntimeBrowserClientPage(
  authority: Parameters<typeof startCloseRuntimeBrowserClientPage>[0],
  input: RuntimeBrowserClientPageRetirement
): Promise<void> {
  await startCloseRuntimeBrowserClientPage(authority, input)
}
