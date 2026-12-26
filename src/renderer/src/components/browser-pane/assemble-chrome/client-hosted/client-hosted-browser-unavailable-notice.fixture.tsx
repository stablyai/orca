import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES } from '#shared/browser/client-hosting/browser-client-hosting-eligibility'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { ClientHostedBrowserUnavailableNotice } from './client-hosted-browser-unavailable-notice'

// A server status without the screencast capability: it has no browser to take the page.
const noBrowserServer = (capabilities: readonly string[]): RuntimeEnvironmentStatus => ({
  status: {
    runtimeId: 'env-1',
    rendererGraphEpoch: 0,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    capabilities: [...capabilities]
  },
  checkedAt: 1
})

// Acts as a teammate's device, whose pages the host never opens on itself.
const teammateEnvironment = teammateViewOwner(
  personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'agent-1', accountId: 'acct-p' })
)

function noticeFixture(
  width: number,
  openDetails: boolean,
  noBrowser = false,
  height = 320,
  hostsHere = false,
  environmentId = 'env-1'
) {
  return defineFixture({
    setup: hostsHere
      ? () => {
          window.api.browser.readClientHostId = () => 'this-desktop'
        }
      : undefined,
    width,
    store: noBrowser
      ? {
          runtimeStatusByEnvironmentId: new Map([
            ['env-1', noBrowserServer(hostsHere ? BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES : [])]
          ])
        }
      : undefined,
    render: () => (
      <div className="relative bg-background" style={{ height }}>
        <ClientHostedBrowserUnavailableNotice
          browserPageId="page-1"
          runtimeEnvironmentId={environmentId}
          worktreeId="wt-1"
          reopenUrl="https://example.com/dashboard"
          placementHostClientId={null}
          onRetry={async () => {}}
        />
      </div>
    ),
    interact: openDetails
      ? async (frame) => {
          frame.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()
          await new Promise((resolve) => requestAnimationFrame(resolve))
          // Scrolled to the end: a clipped Details box would still be cut off here.
          const scroller = frame.querySelector<HTMLElement>('.overflow-y-auto')
          if (scroller) {
            scroller.scrollTop = scroller.scrollHeight
          }
        }
      : undefined
  })
}

export const wide = noticeFixture(640, false)
// The frame adds 16px padding per side, so 272 is a 240px pane: the narrowest where the title stays on one line.
export const narrow = noticeFixture(272, false)
export const narrowDetailsOpen = noticeFixture(272, true)
export const narrowTeammate = noticeFixture(272, false, false, 320, false, teammateEnvironment)
export const narrowNoBrowser = noticeFixture(272, false, true)
// A short split pane: the open Details box must stay reachable by scrolling.
export const shortDetailsOpen = noticeFixture(272, true, false, 200)
// A WSL host has no browser; its page lives on this desktop, so only the connection is gone.
export const connectionLost = noticeFixture(640, false, true, 320, true)
