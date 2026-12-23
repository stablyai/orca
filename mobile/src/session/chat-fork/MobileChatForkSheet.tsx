import { useState } from 'react'
import { Text, View } from 'react-native'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../../components/bottom-drawer/bottom-drawer-modal-host'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { TextField } from '../../components/composer-input/TextField'
import { AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH } from '../../../../src/shared/agent-session/conversation-naming/agent-session-conversation-name'
import { newWorktreeFormStylesSheet } from '../../new-workspace/creation/forms/new-worktree-form-styles'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ChatForkRunTarget } from './chat-fork-run'
import {
  resolveChatForkSelection,
  type ChatForkPicks,
  type ChatForkPreset,
  type ChatForkSource
} from './chat-fork-selection'
import {
  chatForkHostNote,
  chatForkOpenAsLabel,
  chatForkOpenAsNote,
  chatForkRecapScopeLabel,
  chatForkRunAsLabel,
  chatForkWorkspaceLabel,
  MobileChatForkPickers,
  type ChatForkPickerView
} from './MobileChatForkPickers'
import { defaultChatForkName } from './chat-fork-name'
import { useChatForkHosts } from './use-chat-fork-hosts'
import { useChatForkTargetAgents, useChatForkWorkspaceRows } from './use-chat-fork-target'

export type MobileChatForkSheetSource = ChatForkSource & {
  worktreeId: string
  client: RpcClient | null
  capabilities: readonly string[] | undefined
  /** The chat's shown name, which the fork's default name starts from. */
  label?: string
}

/** One Fork sheet: host, workspace, agent and how it runs, each with a default, so Fork works at once. */
export function MobileChatForkSheet(props: {
  visible: boolean
  preset: ChatForkPreset
  source: MobileChatForkSheetSource
  busy: boolean
  progress: string | null
  onConfirm: (target: ChatForkRunTarget) => void
  onClose: () => void
  onAfterClose: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(newWorktreeFormStylesSheet)
  const t = useMobileTranslation()
  const { source } = props
  const [picks, setPicks] = useState<ChatForkPicks>({})
  const [view, setView] = useState<ChatForkPickerView | null>(null)
  const defaultName = defaultChatForkName(
    t,
    source.label?.trim() || TUI_AGENT_DISPLAY_NAMES[source.agent]
  )
  const [name, setName] = useState(defaultName)
  const hosts = useChatForkHosts({
    currentHostId: source.hostId,
    currentClient: source.client,
    currentCapabilities: source.capabilities
  })
  const pickedHost = hosts.find((host) => host.hostId === picks.hostId)
  const targetHost = pickedHost ?? hosts[0]
  const targetClient = targetHost?.status === 'ready' ? targetHost.client : null
  const workspaces = useChatForkWorkspaceRows(
    targetClient,
    targetHost?.hostId ?? source.hostId,
    targetHost?.current === false ? null : source.worktreeId
  )
  const targetAgents = useChatForkTargetAgents(targetClient)
  const selection = resolveChatForkSelection({
    source,
    preset: props.preset,
    hosts,
    targetAgents,
    picks
  })
  const { agent, workspace } = selection
  const host = hosts.find((row) => row.hostId === selection.hostId)
  const pick = (next: ChatForkPicks): void =>
    setPicks((previous) => ({
      ...previous,
      ...next,
      // Picking a workspace other than a new worktree means the person wants to open it.
      ...(next.workspace && next.workspace.kind !== 'new' ? { runAs: 'open' as const } : {})
    }))
  const confirm = (): void => {
    if (!agent || !workspace || !selection.ready || props.busy) {
      return
    }
    if (!selection.openAs) {
      return
    }
    // A cleared field keeps the name the host gives the fork.
    const chosenName = name.trim()
    props.onConfirm({
      hostId: selection.hostId,
      hostLabel: host?.label ?? selection.hostId,
      hostCapabilities: host?.capabilities,
      workspace,
      agent,
      runAs: selection.runAs,
      path: selection.path,
      openAs: selection.openAs,
      recapScope: selection.recapScope,
      ...(chosenName ? { name: chosenName } : {})
    })
  }
  const usageLimitNote =
    source.usageLimited && agent && agent !== source.agent
      ? t(
          'chat.fork.sheet.usageLimited',
          '{{agent}} is at its usage limit, so the fork starts with {{other}}, which gets a recap of this chat as its first message when you fork.',
          { agent: TUI_AGENT_DISPLAY_NAMES[source.agent], other: TUI_AGENT_DISPLAY_NAMES[agent] }
        )
      : null
  // The phone's host has no way to stage a recap unsent, so the note says it is sent.
  const recapNote =
    !usageLimitNote && agent && selection.path === 'recap'
      ? selection.sameAgentRecap
        ? t(
            'chat.fork.sheet.recapNoCopy',
            'An exact copy can’t reach this host or kind, so {{agent}} starts with a recap of this chat up to here, sent as its first message when you fork.',
            { agent: TUI_AGENT_DISPLAY_NAMES[agent] }
          )
        : t(
            'chat.fork.sheet.recapNote',
            '{{agent}} starts with a recap of this chat up to here, sent as its first message when you fork.',
            {
              agent: TUI_AGENT_DISPLAY_NAMES[agent]
            }
          )
      : null
  // The sheet is gone once whichever drawer was showing has closed: the form, or a picker over it.
  const afterClose = (): void => {
    if (!props.visible) {
      props.onAfterClose()
    }
  }
  // iOS can't present a picker's Modal while the sheet's is closing; both share one host instead.
  return (
    <BottomDrawerModalHost>
      <BottomDrawer
        visible={props.visible && view === null}
        // A copy to another workspace can't be stopped; the sheet shows its progress until it ends.
        dismissible={!props.busy}
        onClose={props.onClose}
        onAfterClose={afterClose}
      >
        <View style={styles.header}>
          <SheetHeader
            title={t('chat.fork.sheet.title', 'Fork chat')}
            leading={{
              label: t('common.cancel', 'Cancel'),
              onPress: props.onClose,
              disabled: props.busy
            }}
          />
        </View>
        <SectionHeader title={t('chat.fork.sheet.name', 'Chat name')} />
        <TextField
          value={name}
          onChangeText={setName}
          placeholder={defaultName}
          editable={!props.busy}
          maxLength={AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH}
          autoCapitalize="sentences"
          returnKeyType="done"
        />
        <SectionHeader title={t('chat.fork.sheet.host', 'Host')} />
        <ListGroup>
          <ListRow
            title={host?.label ?? selection.hostId}
            subtitle={host ? chatForkHostNote(host, t) : undefined}
            navigates
            disabled={props.busy || hosts.length < 2}
            onPress={() => setView('host')}
          />
        </ListGroup>
        <SectionHeader title={t('chat.fork.sheet.workspace', 'Workspace')} />
        <ListGroup>
          <ListRow
            title={chatForkWorkspaceLabel(workspace, t)}
            navigates
            disabled={props.busy || selection.runAs === 'subagent'}
            onPress={() => setView('workspace')}
          />
        </ListGroup>
        <SectionHeader title={t('chat.fork.sheet.agent', 'Agent')} />
        <ListGroup separatorInset={LIST_LEADING_INSET}>
          <ListRow
            title={
              agent
                ? TUI_AGENT_DISPLAY_NAMES[agent]
                : targetAgents === null
                  ? t('chat.fork.sheet.hostChecking', 'Checking…')
                  : t('chat.fork.sheet.noAgent', 'No agent on this host can take this fork')
            }
            leading={agent ? <MobileAgentIcon agentId={agent} size={20} /> : undefined}
            navigates
            disabled={props.busy}
            onPress={() => setView('agent')}
          />
        </ListGroup>
        <SectionHeader title={t('chat.fork.sheet.openAs', 'Open as')} />
        <ListGroup>
          <ListRow
            title={chatForkOpenAsLabel(selection.openAs, t)}
            subtitle={chatForkOpenAsNote(selection, t)}
            navigates
            disabled={props.busy || selection.openAs === null}
            onPress={() => setView('openAs')}
          />
        </ListGroup>
        {selection.path === 'recap' ? (
          <>
            <SectionHeader title={t('chat.fork.sheet.context', 'Context')} />
            <ListGroup>
              <ListRow
                title={chatForkRecapScopeLabel(selection.recapScope, t)}
                navigates
                disabled={props.busy}
                onPress={() => setView('context')}
              />
            </ListGroup>
          </>
        ) : null}
        {usageLimitNote || recapNote ? (
          <Text style={styles.notice}>{usageLimitNote ?? recapNote}</Text>
        ) : null}
        {selection.subagentOffered ? (
          <>
            <SectionHeader title={t('chat.fork.sheet.runAs', 'Run as')} />
            <ListGroup>
              <ListRow
                title={chatForkRunAsLabel(selection.runAs, t)}
                navigates
                disabled={props.busy}
                onPress={() => setView('runAs')}
              />
            </ListGroup>
          </>
        ) : null}
        {props.progress ? <Text style={styles.notice}>{props.progress}</Text> : null}
        <View style={styles.footer}>
          <SheetPrimaryButton
            label={t('chat.fork.sheet.fork', 'Fork')}
            busy={props.busy}
            disabled={!selection.ready}
            onPress={confirm}
          />
        </View>
      </BottomDrawer>
      <MobileChatForkPickers
        view={props.visible ? view : null}
        hosts={hosts}
        workspaces={workspaces}
        selection={selection}
        onPick={pick}
        onClose={() => setView(null)}
        onAfterClose={afterClose}
      />
    </BottomDrawerModalHost>
  )
}
