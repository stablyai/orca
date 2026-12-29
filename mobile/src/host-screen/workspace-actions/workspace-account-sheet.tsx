import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import {
  ActionSheetContent,
  type ActionSheetAction
} from '../../components/sheets/ActionSheetModal'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import {
  SYSTEM_DEFAULT_ACCOUNT_PIN,
  agentAccountPinField,
  type AgentAccountPinAgent
} from '../../../../src/shared/agent-accounts/agent-account-pin'
import {
  readWorkspaceAccountState,
  writeAccountPin,
  type WorkspaceAccountState
} from './workspace-account-operations'

const AGENTS: readonly AgentAccountPinAgent[] = ['claude', 'codex']
const AGENT_LABELS: Record<AgentAccountPinAgent, string> = { claude: 'Claude', codex: 'Codex' }

type Level = 'workspace' | 'project'
type Load =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; state: WorkspaceAccountState | null }

/** The workspace's Account page in its menu: each agent's account for the workspace and its
 *  project. The workspace's own choice wins over the project's, which wins over the active one. */
export function WorkspaceAccountSheet({
  row,
  client
}: {
  row: Worktree
  client: UnvalidatedRpcRequestPort | null
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [editing, setEditing] = useState<{ level: Level; agent: AgentAccountPinAgent } | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  // Reads can settle out of order, so only the latest one may show its result.
  const latestRead = useRef(0)
  const reload = useCallback(async () => {
    const read = ++latestRead.current
    if (!client) {
      setLoad({ kind: 'failed', message: offlineText(t) })
      return
    }
    let next: Load
    try {
      next = { kind: 'ready', state: await readWorkspaceAccountState(client, row.worktreeId) }
    } catch (error) {
      next = { kind: 'failed', message: errorText(t, error) }
    }
    if (read === latestRead.current) {
      setLoad(next)
    }
  }, [client, row.worktreeId, t])
  useEffect(() => {
    void reload()
  }, [reload])

  if (load.kind !== 'ready' || load.state === null) {
    const retry = () => {
      setLoad({ kind: 'loading' })
      void reload()
    }
    return <WorkspaceAccountStatus load={load} onRetry={client ? retry : null} />
  }
  const state = load.state
  const systemDefaultLabel = t('accounts.pin.systemDefault', 'System default')
  const labelOf = (agent: AgentAccountPinAgent, id: string | null | undefined) => {
    if (id === SYSTEM_DEFAULT_ACCOUNT_PIN) {
      return systemDefaultLabel
    }
    return id
      ? (state.choices[agent].find((choice) => choice.id === id)?.label ??
          t('accounts.pin.removedAccount', 'Removed account'))
      : null
  }
  const activeLabel = (agent: AgentAccountPinAgent) => {
    const label = labelOf(agent, state.active[agent])
    return label
      ? t('accounts.pin.followActive', 'Active account ({{account}})', { account: label })
      : t('accounts.pin.followActiveDefault', 'Active account')
  }
  const inheritLabel = (level: Level, agent: AgentAccountPinAgent) => {
    const projectLabel =
      level === 'workspace'
        ? labelOf(agent, state.project?.pins[agentAccountPinField(agent)])
        : null
    return projectLabel
      ? t('accounts.pin.followProject', 'Project account ({{account}})', { account: projectLabel })
      : activeLabel(agent)
  }
  const pinOf = (level: Level, agent: AgentAccountPinAgent) =>
    (level === 'workspace' ? state.workspace : state.project?.pins)?.[agentAccountPinField(agent)]

  const save = (level: Level, agent: AgentAccountPinAgent, accountId: string | null) => {
    if (!client || saving) {
      return
    }
    setSaving(true)
    setSaveError(null)
    const target =
      level === 'project' && state.project
        ? { kind: 'project' as const, repoId: state.project.repoId }
        : { kind: 'workspace' as const, worktreeId: row.worktreeId }
    writeAccountPin(client, target, agent, accountId)
      .then(async () => {
        setEditing(null)
        await reload()
      })
      .catch((error: unknown) => setSaveError(errorText(t, error)))
      .finally(() => setSaving(false))
  }

  const errorLine = saveError ? (
    <View style={styles.message}>
      <Text style={styles.errorText}>{saveError}</Text>
    </View>
  ) : null

  if (editing) {
    const { level, agent } = editing
    const current = pinOf(level, agent)
    const actions: ActionSheetAction[] = [
      {
        id: 'inherit',
        label: inheritLabel(level, agent),
        checked: !current,
        disabled: saving,
        skipAutoClose: true,
        onPress: () => save(level, agent, null)
      },
      ...[
        { id: SYSTEM_DEFAULT_ACCOUNT_PIN, label: systemDefaultLabel },
        ...state.choices[agent]
      ].map((choice) => ({
        id: choice.id,
        label: choice.label,
        checked: choice.id === current,
        disabled: saving,
        skipAutoClose: true,
        onPress: () => save(level, agent, choice.id)
      }))
    ]
    return (
      <ActionSheetContent
        title={
          level === 'workspace'
            ? t('hostScreen.workspaceAccount.workspaceTitle', '{{agent}} for this workspace', {
                agent: AGENT_LABELS[agent]
              })
            : t('hostScreen.workspaceAccount.projectTitle', '{{agent}} for the project', {
                agent: AGENT_LABELS[agent]
              })
        }
        actions={actions}
      >
        {errorLine}
      </ActionSheetContent>
    )
  }

  // A pin to a removed account refuses launches, so its rows stay to clear it.
  const overview: ActionSheetAction[] = AGENTS.filter(
    (agent) =>
      state.choices[agent].length > 0 || pinOf('workspace', agent) || pinOf('project', agent)
  ).flatMap((agent) => {
    const levels: Level[] = state.project ? ['workspace', 'project'] : ['workspace']
    return levels.map((level) => ({
      id: `${level}:${agent}`,
      group: agent,
      label:
        level === 'workspace'
          ? t('hostScreen.workspaceAccount.workspaceRow', '{{agent}} · This workspace', {
              agent: AGENT_LABELS[agent]
            })
          : t('hostScreen.workspaceAccount.projectRow', '{{agent}} · Project', {
              agent: AGENT_LABELS[agent]
            }),
      status: labelOf(agent, pinOf(level, agent)) ?? inheritLabel(level, agent),
      navigates: true,
      skipAutoClose: true,
      onPress: () => {
        setSaveError(null)
        setEditing({ level, agent })
      }
    }))
  })
  return (
    <ActionSheetContent
      title={t('hostScreen.workspaceAccount.title', 'Account')}
      message={t(
        'hostScreen.workspaceAccount.description',
        'New Claude and Codex sessions here use this account. The workspace’s choice wins over the project’s.'
      )}
      actions={overview}
    >
      {overview.length === 0 ? (
        <View style={styles.message}>
          <Text style={styles.messageText}>
            {t(
              'hostScreen.workspaceAccount.none',
              'No saved Claude or Codex accounts on this computer. Add one in Accounts.'
            )}
          </Text>
        </View>
      ) : null}
      {errorLine}
    </ActionSheetContent>
  )
}

function WorkspaceAccountStatus({ load, onRetry }: { load: Load; onRetry: (() => void) | null }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  // A reconnect can keep the same client, so a failed read needs its own way to try again.
  const retry: ActionSheetAction[] =
    load.kind === 'failed' && onRetry
      ? [{ id: 'retry', label: t('common.retry', 'Retry'), skipAutoClose: true, onPress: onRetry }]
      : []
  return (
    <ActionSheetContent title={t('hostScreen.workspaceAccount.title', 'Account')} actions={retry}>
      <View style={styles.message}>
        {load.kind === 'loading' ? (
          <ActivityIndicator />
        ) : (
          <Text style={styles.messageText}>
            {load.kind === 'failed'
              ? load.message
              : t(
                  'hostScreen.workspaceAccount.unavailable',
                  'This workspace uses the sign-in on the machine that runs it.'
                )}
          </Text>
        )}
      </View>
    </ActionSheetContent>
  )
}

function offlineText(t: Translate): string {
  return t('hostScreen.workspaceAccount.offline', 'Connect to this computer to choose an account.')
}

function errorText(t: Translate, error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : t('hostScreen.workspaceAccount.failed', "Couldn't load or save the account. Try again.")
}

const stylesSheet = themedStyleSheet((colors) => ({
  message: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    alignItems: 'center'
  },
  messageText: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.statusRed,
    textAlign: 'center'
  }
}))
