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

const NO_DISTROS: ReadonlySet<string> = new Set()

/** The sidebar's one bridge card: a move prompt when there is one, else a removal notice. */
export default function WslBridgeCards(): React.JSX.Element | null {
  const repos = useAppStore((s) => s.repos)
  const folders = useAppStore(selectFolderWorkspaces)
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  const bridgeDistros = useMemo(
    () => wslBridgeDistros({ repos, folders: folders ?? [], settings: null }),
    [repos, folders]
  )
  const prompts = useWslBridgeMovePrompts(acceptsNewWork, registry?.wsl1 ?? NO_DISTROS)
  const notices = useWslBridgeRemovalNotices(registry)
  const card = wslBridgeCardToShow(prompts, notices)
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
