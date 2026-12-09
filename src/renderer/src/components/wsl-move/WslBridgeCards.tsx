import React, { useMemo } from 'react'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useWslHostsAcceptNewWork } from '../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { wslBridgeDistros } from './wsl-bridge-move-prompt-eligibility'
import {
  useWslBridgeDistroRegistry,
  useWslBridgeDistroRegistryRefresh
} from './wsl-bridge-distro-registry'
import {
  wslBridgeCardRereadsOnFocus,
  wslBridgeCardToShow
} from './wsl-bridge-removal-notice-eligibility'
import { useWslBridgeMovePrompts, WslBridgeMovePromptCard } from './WslBridgeMovePrompts'
import { useWslBridgeRemovalNotices, WslBridgeRemovalNoticeCard } from './WslBridgeRemovalNotices'
import { useWslSidebarAskTurn } from './wsl-sidebar-ask-order'

const NO_DISTROS: ReadonlySet<string> = new Set()

/** The sidebar's one bridge card: a move prompt when there is one, else a removal notice, each in its ask turn. */
export default function WslBridgeCards(): React.JSX.Element | null {
  const repos = useAppStore((s) => s.repos)
  const folders = useAppStore(selectFolderWorkspaces)
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  const bridgeDistros = useMemo(
    () => wslBridgeDistros({ repos, folders: folders ?? [], settings: null }),
    [repos, folders]
  )
  const prompts = useWslBridgeMovePrompts(
    acceptsNewWork,
    registry?.wsl1 ?? NO_DISTROS,
    registry?.registered ?? null
  )
  const notices = useWslBridgeRemovalNotices(registry)
  const candidate = wslBridgeCardToShow(prompts, notices)
  // wsl-sidebar-ask-order.ts: the move prompt goes first, then the Windows-drive ask, then this notice.
  const moveTurn = useWslSidebarAskTurn('wsl-move', candidate?.kind === 'prompt')
  const removalTurn = useWslSidebarAskTurn('wsl-removal', candidate?.kind === 'notice')
  const card = moveTurn || removalTurn ? candidate : null
  useWslBridgeDistroRegistryRefresh(bridgeDistros.size > 0, wslBridgeCardRereadsOnFocus(card))
  if (!card) {
    return null
  }
  return card.kind === 'prompt' ? (
    <WslBridgeMovePromptCard key={card.prompt.distro} prompt={card.prompt} />
  ) : (
    <WslBridgeRemovalNoticeCard key={card.notice.key} notice={card.notice} />
  )
}
