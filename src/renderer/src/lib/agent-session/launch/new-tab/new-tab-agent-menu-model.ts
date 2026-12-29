import { selectedClaudeAccount } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  NewTabAgentMenuRow,
  buildNewTabAgentMenuRows
} from '../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { UseDetectedAgentsResult } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import type { AgentPickerDefaultSettings } from '../../../../../../shared/agent-launch/picker/agent-launch-picker-defaults'
import type { CustomAcpAgentId } from '#shared/agent-launch/custom-acp/custom-acp-agent'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** A custom ACP agent the workspace's host defines; it opens only as a chat. */
export type CustomAcpAgentMenuRow = {
  agent: CustomAcpAgentId
  label: string
  executionHostId: ExecutionHostId
  /** The host reported its command is not on its PATH. */
  missing?: true
}

export type NewTabAgentMenuModel =
  | { state: 'loading'; placeholderCount: number }
  | {
      state: 'settled'
      rows: ReturnType<typeof buildNewTabAgentMenuRows>
      customAgents?: readonly CustomAcpAgentMenuRow[]
      detection: UseDetectedAgentsResult
      /** The default these rows were ordered by, so the new-agent badge marks the same agent. */
      defaultTuiAgent?: GlobalSettings['defaultTuiAgent']
      terminalPending?: boolean
      pickerContext?: {
        launchCwd?: string | null
        workspace: ProspectiveWorkspace
        executionHostId: string
        pairingRevision?: number
        runtimeId?: string | null
        settings: AgentPickerDefaultSettings | null
        /** A paired host did not say its settings, so these only stand in for them. */
        settingsInherited?: boolean
        key: string
      }
    }

/** A launch whose workspace may not exist yet, or that starts in a directory of its own. */
export type AgentMenuRowsTarget = {
  workspace: ProspectiveWorkspace
  /** Only a terminal can start here, so chat rows say so instead of dropping the directory. */
  launchCwd?: string | null
}

/** Compare selected launch references before deriving source, profile or catalog views. */
export function sameAgentLaunchPickerModel(a: NewTabAgentMenuModel, b: NewTabAgentMenuModel) {
  if (a === b) {
    return true
  }
  if (a.state !== 'settled' || b.state !== 'settled') {
    return (
      a.state === 'loading' && b.state === 'loading' && a.placeholderCount === b.placeholderCount
    )
  }
  const x = a.pickerContext
  const y = b.pickerContext
  const same = (x: readonly unknown[], y: readonly unknown[]) =>
    x.length === y.length && x.every((value, index) => value === y[index])
  return same(
    [
      a.defaultTuiAgent,
      a.terminalPending,
      x?.key,
      x?.launchCwd,
      x?.executionHostId,
      x?.pairingRevision,
      x?.runtimeId,
      x?.settingsInherited,
      x?.workspace.kind,
      x?.workspace.repoId,
      x?.workspace.worktreeId,
      x?.workspace.executionHostId,
      x?.workspace.executionContext,
      x?.workspace.runtimeEnvironmentId,
      x?.settings?.agentDefaultArgs,
      x?.settings?.agentLaunchChoices,
      x?.settings?.agentPermissionDefault,
      x?.settings?.agentPermissionOverrides,
      x?.settings?.nativeChatSessionOptions,
      selectedClaudeAccount(x?.settings),
      x?.settings?.nativeChatPermissionMode,
      a.detection.detectionFailed,
      a.detection.needsServerUpdate,
      a.detection.hostUnavailableReason,
      a.detection.hostChecking,
      ...(a.detection.detectedIds ?? []),
      ...a.rows.flatMap((row) => [
        row.agent,
        row.kind,
        row.executionHostId,
        'reason' in row ? row.reason : undefined,
        'setup' in row ? row.setup : undefined
      ]),
      ...(a.customAgents ?? []).flatMap((row) => [row.agent, row.label, row.missing])
    ],
    [
      b.defaultTuiAgent,
      b.terminalPending,
      y?.key,
      y?.launchCwd,
      y?.executionHostId,
      y?.pairingRevision,
      y?.runtimeId,
      y?.settingsInherited,
      y?.workspace.kind,
      y?.workspace.repoId,
      y?.workspace.worktreeId,
      y?.workspace.executionHostId,
      y?.workspace.executionContext,
      y?.workspace.runtimeEnvironmentId,
      y?.settings?.agentDefaultArgs,
      y?.settings?.agentLaunchChoices,
      y?.settings?.agentPermissionDefault,
      y?.settings?.agentPermissionOverrides,
      y?.settings?.nativeChatSessionOptions,
      selectedClaudeAccount(y?.settings),
      y?.settings?.nativeChatPermissionMode,
      b.detection.detectionFailed,
      b.detection.needsServerUpdate,
      b.detection.hostUnavailableReason,
      b.detection.hostChecking,
      ...(b.detection.detectedIds ?? []),
      ...b.rows.flatMap((row) => [
        row.agent,
        row.kind,
        row.executionHostId,
        'reason' in row ? row.reason : undefined,
        'setup' in row ? row.setup : undefined
      ]),
      ...(b.customAgents ?? []).flatMap((row) => [row.agent, row.label, row.missing])
    ]
  )
}

/** Why a terminal choice waits: its host has not finished connecting. */
export function terminalPendingLabel(t: Translate = translate): string {
  return t('auto.components.NewWorkspaceComposerCard.connectingHost', 'Connecting…')
}

/** A chat uses host admission; only a terminal needs the host's shell before it can start. */
export function terminalPendingReason(
  terminalPending: boolean | undefined,
  row: NewTabAgentMenuRow | undefined,
  t?: Translate
): string | undefined {
  return terminalPending && (row?.kind === 'cli' || row?.kind === 'terminal')
    ? terminalPendingLabel(t)
    : undefined
}
