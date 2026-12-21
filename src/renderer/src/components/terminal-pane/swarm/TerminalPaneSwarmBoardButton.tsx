import { useMemo } from 'react'
import { Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSwarmBoardState } from '@/components/native-chat/swarm/use-swarm-board-state'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { SwarmTarget } from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { toggleTerminalSwarmBoard, useTerminalSwarmBoardOpen } from './terminal-swarm-board-state'

export function TerminalPaneSwarmBoardButton({
  paneKey,
  worktreeId
}: {
  paneKey: string
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = useAppStoreKey('agentStatusByPaneKey', (map) => map.get(paneKey))
  const ownerEnvironmentId = useWorkspaceRuntimeEnvironmentId(worktreeId)
  const runtimeTarget = useMemo(
    () => runtimeTargetForOwnerEnvironment(ownerEnvironmentId),
    [ownerEnvironmentId]
  )
  const isAntigravityTerminal = entry?.agentType === 'antigravity'
  const conversationId = entry?.providerSession?.id
  const target = useMemo<SwarmTarget | null>(
    () =>
      isAntigravityTerminal
        ? {
            kind: 'terminal',
            paneKey,
            ...(conversationId ? { conversationId } : {})
          }
        : null,
    [isAntigravityTerminal, paneKey, conversationId]
  )
  const swarmState = useSwarmBoardState({
    target,
    enabled: isAntigravityTerminal,
    runtimeTarget
  })
  const isOpen = useTerminalSwarmBoardOpen(paneKey)

  if (!isAntigravityTerminal || !swarmState.hasSwarm) {
    return null
  }

  const label = t('components.terminal-pane.swarm.openBoard', 'Open Swarm Board')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          aria-pressed={isOpen}
          onClick={(event) => {
            event.stopPropagation()
            toggleTerminalSwarmBoard(paneKey)
          }}
        >
          <Users className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
