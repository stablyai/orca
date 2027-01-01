import React, { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useWslHostsAcceptNewWork } from '../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  wslBridgeDistroProjects,
  wslBridgeMovePromptsInRegistry
} from './wsl-bridge-move-prompt-eligibility'
import {
  useWslBridgeDistroRegistry,
  useWslBridgeDistroRegistryRefresh
} from '../wsl-bridge-distro-registry'
import {
  wslBridgeCardsRereadOnFocus,
  wslBridgeCardToShow
} from './wsl-bridge-removal-notice-eligibility'
import { useWslBridgeMovePrompts, WslBridgeMovePromptCard } from './WslBridgeMovePrompts'
import { useWslBridgeRemovalNotices, WslBridgeRemovalNoticeCard } from './WslBridgeRemovalNotices'
import { useWslSidebarAskTurn } from './wsl-sidebar-ask-order'

const EMPTY_LEGACY_IDS: readonly string[] = []

/** The sidebar's one bridge card: a move prompt when there is one, else a removal notice, each in its ask turn. */
export default function WslBridgeCards(): React.JSX.Element | null {
  const repos = useAppStoreKey('repos')
  const folders = useAppStore(selectFolderWorkspaces)
  const legacyIds = useAppStoreKey(
    'settings',
    (settings) => settings?.wslDriveLegacyGitRepoIds ?? EMPTY_LEGACY_IDS
  )
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  // One walk per catalog change, shared by both notice lists and the registry read.
  const distroProjects = useMemo(
    () =>
      wslBridgeDistroProjects({
        repos,
        folders: folders ?? [],
        settings: { wslDriveLegacyGitRepoIds: legacyIds }
      }),
    [repos, folders, legacyIds]
  )
  const unfilteredPrompts = useWslBridgeMovePrompts(acceptsNewWork)
  const prompts = useMemo(
    () => wslBridgeMovePromptsInRegistry(unfilteredPrompts, registry),
    [unfilteredPrompts, registry]
  )
  const notices = useWslBridgeRemovalNotices(distroProjects, registry)
  // Registry-independent, so a focus re-read never recomputes it.
  const unknownRegistryNotices = useWslBridgeRemovalNotices(distroProjects, null)
  const candidate = wslBridgeCardToShow(prompts, notices)
  // wsl-sidebar-ask-order.ts: the move prompt goes first, then the Windows-drive ask, then this notice.
  const moveTurn = useWslSidebarAskTurn('wsl-move', candidate?.kind === 'prompt')
  const removalTurn = useWslSidebarAskTurn('wsl-removal', candidate?.kind === 'notice')
  const card = moveTurn || removalTurn ? candidate : null
  useWslBridgeDistroRegistryRefresh(
    distroProjects.size > 0,
    wslBridgeCardsRereadOnFocus({ registry, unfilteredPrompts, unknownRegistryNotices, notices })
  )
  if (!card) {
    return null
  }
  return card.kind === 'prompt' ? (
    <WslBridgeMovePromptCard key={card.prompt.distro} prompt={card.prompt} />
  ) : (
    <WslBridgeRemovalNoticeCard key={card.notice.key} notice={card.notice} />
  )
}
