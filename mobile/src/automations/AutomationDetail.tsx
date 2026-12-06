import { automationOrphanIssueText } from './automation-orphan-issue-copy'
import type { Translate } from '../i18n/mobile-i18n'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, type HostInstance } from 'react-native'
import { Ellipsis, History, Pencil, Play, Trash2 } from 'lucide-react-native'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  loadAutomationTargets,
  automationSetupKey,
  workspaceMatchesSetup,
  type AutomationTargets
} from './automation-target-inventory'
import { useMobilePendingControl } from '../components/controls/use-mobile-pending-control'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { Button } from '../ui/components/Button'
import { Dialog } from '../ui/components/Dialog'
import { IconButton } from '../ui/components/IconButton'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import { Text } from '../ui/components/Text'
import { ChevronRightGlyph } from '../ui/glyphs'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { AutomationNote, type AutomationHeaderBar } from './AutomationControls'
import { automationNextRunShortLabel } from './automation-next-run-label'
import { automationScheduleText } from './automation-schedule-label'
import { mobileTuiAgentLabel } from '../agents/mobile-tui-agents'
import type { MobileAutomationRow } from './automation-reply-schema'
import type { AutomationEditorSection } from './AutomationEditor'

export function AutomationDetail(props: {
  row: MobileAutomationRow
  client: RpcClient | null
  disabled: boolean
  projectName: string | undefined
  onToggle: (enabled: boolean) => void
  /** Opens the editor on the section a row shows. */
  onEdit: (section: AutomationEditorSection) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { automation, item } = props.row
  const client = props.client
  const [inventory, setInventory] = useState<{
    client: RpcClient
    generation: number | undefined
    targets: AutomationTargets
  } | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    let active = true
    let readId = 0
    const refresh = () => {
      const id = ++readId
      setInventory(null)
      if (client.getState() !== 'connected') {
        return
      }
      const generation = client.getGeneration?.()
      const current = () =>
        active &&
        id === readId &&
        generation === client.getGeneration?.() &&
        client.getState() === 'connected'
      void loadAutomationTargets(client)
        .then((targets) => {
          if (current()) {
            setInventory({ client, generation, targets })
          }
        })
        .catch(() => {
          if (current()) {
            setInventory(null)
          }
        })
    }
    refresh()
    const stop = client.onStateChange(refresh)
    return () => {
      active = false
      stop()
    }
  }, [client])
  const targets =
    inventory?.client === client &&
    inventory?.generation === client?.getGeneration?.() &&
    client?.getState() === 'connected'
      ? inventory?.targets
      : undefined
  const owner = item.selector
  const hostId =
    owner.kind === 'self' ? 'local' : owner.kind === 'ssh' ? `ssh:${owner.targetId}` : null
  const registered =
    owner.kind === 'self' ||
    (owner.kind === 'ssh' &&
      targets?.sshTargets.some(
        (target) => target.id === owner.targetId && target.generation === owner.targetGeneration
      ))
  const context = automation.runContext
  const setups = registered
    ? (targets?.setups.filter(
        (entry) =>
          entry.hostId === hostId &&
          (context
            ? entry.projectId === context.projectId &&
              automationSetupKey(entry) ===
                automationSetupKey({ ...context, id: context.projectHostSetupId })
            : entry.repoId === automation.projectId)
      ) ?? [])
    : []
  const setup = setups.length === 1 ? setups[0] : undefined
  const workspaces =
    setup &&
    targets &&
    !targets.coverage.truncated &&
    targets.coverage.hostScope.hostIds.includes(setup.hostId) &&
    !targets.coverage.hostScope.omittedHostIds.includes(setup.hostId)
      ? targets.workspaces.filter(
          (entry) =>
            entry.worktreeId === automation.workspaceId && workspaceMatchesSetup(entry, setup)
        )
      : []
  const workspace = workspaces.length === 1 ? workspaces[0] : undefined
  const unavailable = t('automations.mobile.unavailable', 'Unavailable')
  const agentLabel = mobileTuiAgentLabel(automation.agentId)
  const editable = !props.disabled && item.selector.kind !== 'orphan'
  const drill = (section: AutomationEditorSection) =>
    editable ? { navigates: true, onPress: () => props.onEdit(section) } : {}
  return (
    <>
      {item.selector.kind === 'orphan' ? (
        <AutomationNote error className="px-8 pt-4">
          {automationOrphanIssueText(item.selector.issue, t)}
        </AutomationNote>
      ) : null}
      <ListSection first>
        <ListRow
          title={t('automations.mobile.on', 'On')}
          disabled={props.disabled}
          toggle={{
            accessibilityLabel: t('automations.mobile.runOnSchedule', 'Run {{name}} on schedule', {
              name: automation.name
            }),
            value: automation.enabled,
            onValueChange: props.onToggle,
            disabled: props.disabled
          }}
        />
      </ListSection>
      <ListSection header={t('automations.mobile.schedule', 'Schedule')}>
        <ListRow
          key="repeats"
          title={t('automations.mobile.repeats', 'Repeats')}
          value={automationScheduleText(automation, t, intlLocale)}
          {...drill('when')}
        />
        <ListRow
          key="agent"
          title={t('automations.mobile.agent', 'Agent')}
          accessibilityLabel={`${t('automations.mobile.agent', 'Agent')}, ${agentLabel}`}
          // ListRow's value, with the agent's mark before it.
          trailing={
            <View className="max-w-[60%] shrink flex-row items-center gap-2">
              <MobileAgentIcon agentId={automation.agentId} size={16} />
              <Text tone="muted" numberOfLines={1} className="shrink">
                {agentLabel}
              </Text>
            </View>
          }
          {...drill('where')}
        />
        <ListRow
          key="project"
          title={t('automations.mobile.project', 'Project')}
          value={props.projectName ?? setup?.label ?? unavailable}
          {...drill('where')}
        />
        <ListRow
          key="workspace"
          title={t('automations.mobile.workspace', 'Workspace')}
          value={
            automation.workspaceMode === 'existing'
              ? workspace?.displayName || unavailable
              : t('automations.mobile.newEachRun', 'New each run')
          }
          {...drill('where')}
        />
      </ListSection>
      <ListSection header={t('automations.mobile.instructions', 'Instructions')}>
        <AutomationTextRow
          text={automation.prompt}
          onPress={editable ? () => props.onEdit('prompt') : undefined}
        />
      </ListSection>
    </>
  )
}

/** A row holding a whole paragraph, which ListRow would clip to one line. */
function AutomationTextRow(props: { text: string; onPress?: () => void }) {
  const colors = useUiColors()
  const content = (pressed: boolean) => (
    <MotionSurface
      className="min-h-11 flex-row items-center gap-3 px-4 py-3"
      style={pressFillStyle(pressed, colors.fillPressed)}
    >
      <Text className="min-w-0 flex-1">{props.text}</Text>
      {props.onPress ? (
        <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
      ) : null}
    </MotionSurface>
  )
  return props.onPress ? (
    <Pressable accessibilityRole="button" accessibilityLabel={props.text} onPress={props.onPress}>
      {({ pressed }) => content(pressed)}
    </Pressable>
  ) : (
    <View>{content(false)}</View>
  )
}

type DetailMenuActions = {
  disabled: boolean
  onEdit: () => void
  onRuns: () => void
  onDelete: () => void
}

/** The detail's bar: the automation's name over its next run, and ⋯. */
export function automationDetailBar(
  row: MobileAutomationRow,
  onBack: () => void,
  actions: DetailMenuActions,
  t: Translate,
  intlLocale: string
): AutomationHeaderBar {
  return {
    page: {
      kind: 'automation',
      title: row.automation.name,
      subtitle: automationNextRunShortLabel(row.automation, t, intlLocale),
      onBack
    },
    trailing: <AutomationDetailMenu {...actions} name={row.automation.name} />
  }
}

/** The detail's ⋯ in the bar: Edit, All runs and Delete, which asks first. */
function AutomationDetailMenu(props: DetailMenuActions & { name: string }) {
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const anchor = useRef<HostInstance>(null)
  return (
    <>
      <Dialog
        visible={confirming}
        title={t('common.delete', 'Delete')}
        message={t(
          'automations.mobile.deleteRetained',
          'Delete “{{name}}” and its retained runs?',
          { name: props.name }
        )}
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={t('common.delete', 'Delete')}
        destructive
        onClose={() => setConfirming(false)}
        onConfirm={props.onDelete}
      />
      <View ref={anchor} collapsable={false}>
        <IconButton
          icon={Ellipsis}
          accessibilityLabel={t('automations.mobile.moreActions', 'More actions')}
          onPress={() => setOpen(true)}
        />
      </View>
      <PullDownMenu
        visible={open}
        anchorRef={anchor}
        onClose={() => setOpen(false)}
        groups={[
          [
            {
              label: t('automations.mobile.edit', 'Edit'),
              icon: Pencil,
              disabled: props.disabled,
              onPress: props.onEdit
            },
            {
              label: t('automations.mobile.allRuns', 'All runs'),
              icon: History,
              onPress: props.onRuns
            }
          ],
          [
            {
              label: t('common.delete', 'Delete'),
              icon: Trash2,
              destructive: true,
              disabled: props.disabled,
              closeBeforePress: true,
              onPress: () => setConfirming(true)
            }
          ]
        ]}
      />
    </>
  )
}

/** Run now, the detail's one action, in the toolbar at the foot of the screen. BottomToolbar's
 *  frame, with a Button that can show its own spinner while the run starts. */
export function AutomationRunNowBar(props: {
  disabled: boolean
  onRun: () => Promise<boolean>
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const control = useMobilePendingControl<'run'>()
  return (
    <AutomationToolbar bottomInset={props.bottomInset}>
      <Button
        label={t('automations.mobile.runNow', 'Run now')}
        icon={Play}
        loading={control.pending === 'run'}
        disabled={props.disabled}
        onPress={() => void control.run('run', props.onRun)}
      />
    </AutomationToolbar>
  )
}

/** BottomToolbar's frame (hairline, 8 above, trailing action) around a Button of the page's own. */
export function AutomationToolbar(props: {
  children: ReactNode
  bottomInset: number
  onHeight?: (height: number) => void
}) {
  return (
    <View
      className="bg-background"
      style={{ paddingBottom: props.bottomInset }}
      onLayout={(event) => props.onHeight?.(event.nativeEvent.layout.height)}
    >
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
      <View className="flex-row items-center pt-2 pr-4 pl-1">
        <View className="flex-1" />
        {props.children}
      </View>
    </View>
  )
}
