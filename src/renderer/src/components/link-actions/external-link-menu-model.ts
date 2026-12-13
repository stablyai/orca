import {
  canSourceOwnerOpenInOrca,
  openRoutedHttpLink,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import {
  openOwnedHttpLink,
  type HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import {
  canOpenAppHttpLinkInOrca,
  openAppHttpLink
} from '@/lib/browser/navigation/app-http-link-open'

/** A right-clicked web link and how its surface opens it. */
export type ExternalLinkMenuTarget = {
  url: string
  /** Whether the link's source can open it in Orca's browser. */
  canOpenInOrca: boolean
  /** `browserId` picks an installed browser for a system open; absent uses the configured default. */
  open: (destination: HttpLinkDestination, browserId?: string) => void
}

/** A link whose owner the surface knows, routed as that owner's own click would be. */
export function ownedExternalLinkTarget(
  url: string,
  {
    worktreeId,
    sourceOwner,
    canOpenOwnedBrowser
  }: {
    worktreeId: string | null
    sourceOwner: HttpLinkSourceOwner
    /** Whether a runtime or SSH owner can reach Orca's browser for this workspace. */
    canOpenOwnedBrowser: boolean
  }
): ExternalLinkMenuTarget {
  return {
    url,
    canOpenInOrca:
      Boolean(worktreeId) && canSourceOwnerOpenInOrca(sourceOwner, canOpenOwnedBrowser),
    open: (destination, browserId) => {
      const picked = browserId ? { browserId } : {}
      if (worktreeId) {
        openRoutedHttpLink(url, {
          worktreeId,
          sourceOwner,
          forceDestination: destination,
          ...picked
        })
      } else {
        openOwnedHttpLink(url, {
          worktreeId: null,
          sourceOwner,
          forceSystemBrowser: true,
          ...picked
        })
      }
    }
  }
}

/** A link in Orca's own UI, opened like a left-click on it in the given or active workspace. */
export function appExternalLinkTarget(
  url: string,
  worktreeId: string | null
): ExternalLinkMenuTarget {
  return {
    url,
    canOpenInOrca: canOpenAppHttpLinkInOrca(worktreeId),
    open: (destination, browserId) =>
      void openAppHttpLink(url, { worktreeId, destination, ...(browserId ? { browserId } : {}) })
  }
}
