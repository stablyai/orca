import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  noteExternalBrowserPageDrive,
  type ExternalDriveProvenance
} from '../../../browser/guest-lifecycle/prompts/browser-external-app-guest-state'
import { waitForTabRegistration } from '../../../ipc/browser/browser-tab-registration-wait'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'

/**
 * Remounts a renderer tab's page in another profile, where its new guest loads the page again. A
 * paired device's switch marks the page first, so that guest registers marked.
 */
export async function setRendererTabProfile(
  windowId: number,
  browserPageId: string,
  profile: Pick<BrowserSessionProfile, 'id' | 'partition'>,
  provenance: ExternalDriveProvenance
): Promise<void> {
  noteExternalBrowserPageDrive(browserPageId, provenance)
  const reply = await getRuntimeDesktopSurface().requestRenderer<{
    requestId: string
    error?: string
  }>(windowId, {
    channel: 'browser:requestTabSetProfile',
    replyChannel: 'browser:tabSetProfileReply',
    payload: {
      browserPageId,
      profileId: profile.id,
      sessionPartition: profile.partition
    },
    timeoutMs: 10_000,
    timeoutMessage: 'Tab profile update timed out'
  })
  if (reply.error) {
    throw new Error(reply.error)
  }
  // Profile changes remount the guest; wait until follow-up commands can use it.
  try {
    await waitForTabRegistration(browserPageId)
  } catch {
    // Hidden worktrees may register only on their next mount.
  }
}
