// The permission and project a bot's card proposes, as New bot shows them when its owner edits the card.
import { useState } from 'react'
import { Pressable } from 'react-native'
import { Folder, X } from 'lucide-react-native'
import type { AgentChatPermissionMode } from '../../../../src/shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  offerAgentUnpicked,
  shownOfferPermission
} from '../../../../src/shared/bots/create/bot-offer-access'
import type { BotProposal } from '../../../../src/shared/bots/create/bot-proposal'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  permissionChoiceColor,
  permissionChoiceLeading
} from '../../session/native-chat/input/session-options/mobile-native-chat-permission-mode-icons'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { mobilePermissionModeCopy } from '../settings/mobile-permission-mode-copy'

/** A card's proposal, without its project once the owner removes it; else a picked `template`. */
export function useOfferedProposal(offered: BotProposal | undefined, template?: BotProposal) {
  const [removed, setRemoved] = useState(false)
  return {
    proposal: offered && removed ? { ...offered, project: undefined } : (offered ?? template),
    removeProject: () => setRemoved(true),
    unpicked: (agent: string, chosen?: string) =>
      offerAgentUnpicked(agent, chosen, offered?.permissionMode)
  }
}

function PermissionRow(props: { agent: string; mode: AgentChatPermissionMode }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { label, description } = mobilePermissionModeCopy(props.agent, props.mode, t)
  const color = permissionChoiceColor(colors, props.mode)
  return (
    <ListRow
      title={t('bots.settings.permissions', 'Permissions')}
      value={label}
      valueColor={color}
      valueIcon={permissionChoiceLeading(colors, props.mode, 14)}
      subtitle={props.mode === 'full-access' ? description : undefined}
      subtitleColor={color}
    />
  )
}

function ProjectRow(props: { name: string; busy: boolean; onRemove: () => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <ListRow
      title={t('hostScreen.workspaceOptionControls.project', 'Project')}
      value={props.name}
      valueIcon={<Folder size={14} color={colors.textMuted} />}
      accessory={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.remove', 'Remove')}
          disabled={props.busy}
          hitSlop={spacing.md}
          onPress={props.onRemove}
        >
          <X size={16} color={colors.textMuted} />
        </Pressable>
      }
    />
  )
}

/** Rows for a ListGroup: the permission as a picked `agent` will run it, and the project with its remove button. */
export function newBotOfferAccessRows(
  proposal: BotProposal | undefined,
  agent: string | null,
  busy: boolean,
  onRemoveProject: () => void
): React.JSX.Element[] {
  const { permissionMode: mode, project } = proposal ?? {}
  return [
    mode && agent ? (
      <PermissionRow key="permission" agent={agent} mode={shownOfferPermission(agent, mode)} />
    ) : null,
    project ? (
      <ProjectRow key="project" name={project.name} busy={busy} onRemove={onRemoveProject} />
    ) : null
  ].filter((row) => row !== null)
}
