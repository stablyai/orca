import { readHostBots, refreshBotHost, updateBot } from '@/lib/bot-catalog'
import { readConnectorNeedsSignIn } from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { readBotLinear } from '@/lib/bot-linear-state'
import { botLinearWorkspaces } from '../../../../../shared/bot-types'
import type { ConnectorLinearWorkspace } from '../../../../../shared/connector-bot-linear-contract'
import { readOrcaCloudSignedOut } from '../orca-cloud-signed-out'
import { withLinearWorkspace } from './linear-setup-step'

/** Re-reads the target and verifies sign-in and workspace install state before saving. */
export async function saveBotLinearWorkspace(
  target: BotRef,
  workspace: ConnectorLinearWorkspace,
  isActive: () => boolean
): Promise<'saved' | 'removed' | 'stopped'> {
  await refreshBotHost(target.hostId)
  if (
    !isActive() ||
    readOrcaCloudSignedOut(target.hostId) ||
    readConnectorNeedsSignIn(target.hostId)
  ) {
    return 'stopped'
  }
  const linearView = readBotLinear(target.hostId)
  if (
    linearView.status !== 'ready' ||
    !linearView.linear.workspaces.some(
      (entry) => entry.workspaceId === workspace.workspaceId && entry.installed
    )
  ) {
    return 'stopped'
  }
  const currentBot = readHostBots(target.hostId).find((entry) => entry.id === target.id)
  if (!currentBot) {
    return 'removed'
  }
  await updateBot(currentBot, {
    linearWorkspaces: withLinearWorkspace(botLinearWorkspaces(currentBot), workspace)
  })
  return isActive() ? 'saved' : 'stopped'
}
