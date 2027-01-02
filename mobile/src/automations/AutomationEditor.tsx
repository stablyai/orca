// The automation editor: one sheet like the agents' editor (Name, What should it do?, Where, When),
// with Advanced one page down. A detail row opens it on just its own section.
import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY } from '../../../src/shared/automations/automation-runtime-capabilities'
import { BottomDrawer, OptionPager, useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerModalHostBackClaim } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { MessageBox } from '../components/composer-input/MessageBox'
import { TextField } from '../components/composer-input/TextField'
import { groupFieldStylesSheet } from '../components/composer-input/composer-input-styles'
import { triggerError } from '../platform/haptics/haptics'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { translate, type Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { SettingsNote } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileAutomationRow } from './automation-reply-schema'
import { automationShowRead } from './automation-operations'
import { automationOwnedBy } from './use-automation-runs'
import { useAutomationAgents } from './use-automation-agents'
import type { HeldAutomationTargets } from './use-automation-targets'
import {
  automationSetupKey,
  workspaceMatchesSetup,
  loadAutomationTargets,
  type AutomationTargets
} from './automation-target-inventory'
import {
  automationDraftEdits,
  automationDraftChanged,
  validateAutomationDraft,
  type AutomationDraft
} from './automation-draft'
import {
  SECTION_FIELDS,
  TARGET_FIELDS,
  untouchedAutomationForm,
  useAutomationEditorDraft,
  type AutomationEditorSection
} from './use-automation-editor-draft'
import type { AutomationTextField, TextStarts } from './automation-text-starts'
import { useAutomationTargetDrafts } from './use-automation-target-drafts'
import { useAutomationLeaveGuard, type AutomationLeaveSlot } from './AutomationEditorNavigation'
import type { PresentAutomationSheet } from './AutomationSheets'
import { SavedTextChanged } from './SavedTextChanged'
import { BotAutomationWhenRows } from './BotAutomationWhenRows'
import { AutomationWhereRows } from './AutomationWhereRows'
import { AutomationAdvancedRows, AutomationTimeZoneRow } from './AutomationAdvancedRows'
import { automationErrorMessage, isAgentVerificationRefusal } from './automation-error'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'

export type { AutomationEditorSection } from './use-automation-editor-draft'

export function AutomationEditor(props: {
  visible: boolean
  client: RpcClient
  /** The automation as it was listed; read again before Save. Absent for a new one. */
  row?: MobileAutomationRow
  /** The same one as the page lists it now: a save made elsewhere while this is open. */
  listed?: MobileAutomationRow['automation']
  /** What the page already read; this reads it again. */
  held: Pick<HeldAutomationTargets, 'targets' | 'keep'>
  section?: AutomationEditorSection
  initialDraft?: AutomationDraft
  initialTextStarts?: TextStarts
  /** Where unsaved edits are kept; they come back when this editor opens again, even after a kill. */
  draftKey: string
  onDraftChange: (draft: AutomationDraft) => void
  busy: boolean
  /** Why the last save failed, from the page's catalog. */
  saveError: string | null
  connected: boolean
  capabilities: readonly string[]
  present: PresentAutomationSheet
  onClose: () => void
  onAfterClose: () => void
  leaveGuard?: AutomationLeaveSlot
  onSave: (draft: AutomationDraft, original: AutomationDraft, targets: AutomationTargets) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const { present, row } = props
  const [targets, setTargets] = useState(props.held.targets)
  const [fresh, setFresh] = useState<MobileAutomationRow['automation'] | null>(null)
  const current = fresh ?? row?.automation
  const form = useAutomationEditorDraft(
    props.draftKey,
    () => untouchedAutomationForm(row?.automation, targets),
    props.initialDraft,
    props.initialTextStarts
  )
  const { draft, setDraft, original } = form
  // Unsaved edits restored from outside the row's section open the whole editor, so none hide.
  const requested = props.section
  const section =
    requested &&
    Object.keys(automationDraftEdits(original.current, draft) ?? {}).every(
      (field) => field.endsWith('Edited') || SECTION_FIELDS[requested].includes(field)
    )
      ? requested
      : undefined
  const changed = automationDraftChanged(original.current, draft)
  const leave = useAutomationLeaveGuard(changed, props.leaveGuard, present, form.discard)
  const selectTargetDraft = useAutomationTargetDrafts(original, row === undefined)
  const pager = useOptionPager<'advanced'>()
  const backToForm = pager.page
    ? () => {
        pager.close()
        return true
      }
    : null
  useBottomDrawerModalHostBackClaim(backToForm)
  useBackClaim(backToForm)
  // The form stands on what the computer holds now; an edit waits for that before it can be saved.
  const [settled, setSettled] = useState(row === undefined && targets !== null)
  // Kept across projects, whose agents are only known once detected.
  const chosenAgent = useRef(draft.agentId)
  const [error, setError] = useState<string | null>(null)
  const [inventoryLimit, setInventoryLimit] = useState(200)
  const [reload, setReload] = useState(0)
  const locked = props.busy || !props.connected
  const disabled = locked || !targets
  const setup = targets?.setups.find((entry) => automationSetupKey(entry) === draft.setupId)
  const workspaces =
    targets?.workspaces.filter((workspace) => setup && workspaceMatchesSetup(workspace, setup)) ??
    []
  const agentRead = useAutomationAgents({
    client: props.client,
    connected: props.connected,
    setup,
    workspaceId: (draft.workspaceMode === 'existing' && draft.workspaceId) || undefined,
    onRead: (options) => {
      const agentId = options[0]?.agent ?? null
      // The default agent is part of the untouched form, not an edit to ask about.
      original.current.agentId ??= agentId
      const chosen = options.find((option) => option.agent === chosenAgent.current)?.agent
      setDraft((form) => (form.agentId ? form : { ...form, agentId: chosen ?? agentId }))
    }
  })
  const { agents } = agentRead
  const agentsLoading = targets === null || agentRead.loading

  useEffect(() => {
    if (!props.connected) {
      return
    }
    let active = true
    const generation = props.client.getGeneration?.()
    // The connection changed path mid-read, so its answer can't be trusted; read again.
    const moved = () => generation !== props.client.getGeneration?.()
    const saved =
      row && !settled
        ? automationShowRead
            .request(props.client, automationOwnedBy(row), { failWhenDisconnected: true })
            .then((reply) => automationShowRead.interpret(reply).automation)
        : undefined
    void Promise.all([loadAutomationTargets(props.client, inventoryLimit), saved])
      .then(([next, automation]) => {
        if (!active) {
          return
        }
        if (moved()) {
          setReload((value) => value + 1)
          return
        }
        setTargets(next)
        props.held.keep(next)
        setError(null)
        if (!settled) {
          setSettled(true)
          setFresh(automation ?? null)
          form.rebase(untouchedAutomationForm(automation, next))
        }
      })
      .catch((failure: unknown) => {
        if (!active) {
          return
        }
        if (moved()) {
          setReload((value) => value + 1)
        } else {
          setError(automationErrorMessage(failure, translate))
        }
      })
    return () => {
      active = false
    }
  }, [props.client, props.connected, reload, inventoryLimit])

  // What was typed stays; the notice under it says when Save would replace another text.
  const { listed } = props
  useEffect(() => {
    if (settled && listed && current && listed.updatedAt > current.updatedAt) {
      setFresh(listed)
      form.rebase(untouchedAutomationForm(listed, targets))
    }
  }, [settled, listed])

  useEffect(() => {
    props.onDraftChange(draft)
  }, [draft, props.onDraftChange])

  // A failed read keeps its Refresh row while the form is typed in.
  const clearError = () => (settled ? setError(null) : undefined)
  function change(patch: Partial<AutomationDraft>) {
    form.choose(Object.keys(patch))
    chosenAgent.current = patch.agentId ?? chosenAgent.current
    setDraft((current) => ({ ...current, ...patch }))
    clearError()
  }
  function changeTarget(patch: Partial<AutomationDraft>) {
    form.choose(TARGET_FIELDS)
    setDraft((current) => selectTargetDraft(current, patch))
    clearError()
  }
  const ready =
    settled &&
    targets !== null &&
    !agentsLoading &&
    filledIn(draft) &&
    (row !== undefined || setup !== undefined)
  function submit() {
    const validation = validateAutomationDraft(draft, current)
    if (validation) {
      triggerError()
      setError(validation)
      return
    }
    if (targets) {
      props.onSave(draft, original.current, targets)
    }
  }

  const savedTextChanged = (field: AutomationTextField) =>
    row && settled && form.savedTextChanged(field) ? (
      <View key={`${field}-changed`}>
        <SavedTextChanged disabled={props.busy} onUseSaved={() => form.useSavedText(field)} />
      </View>
    ) : null
  const whereRows = (
    <AutomationWhereRows
      draft={draft}
      current={current}
      targets={targets}
      setup={setup}
      workspaces={workspaces}
      agents={agents}
      agentsLoading={agentsLoading}
      disabled={disabled}
      present={present}
      change={change}
      changeTarget={changeTarget}
      onLoadMore={() =>
        setInventoryLimit(Math.max(inventoryLimit + 200, targets?.coverage.totalCount ?? 0))
      }
    />
  )
  const agentError = agentRead.failure ? automationErrorMessage(agentRead.failure.error, t) : null
  const noAgents = !agentsLoading && !agentError && setup && agents.length === 0 && !row
  // A failed save lands in the page's notes, which the sheet covers.
  const note = error ?? agentError ?? props.saveError
  // Refreshing can't help a host too old to check agents; the notice offers the update instead.
  const hostOutdated = !error && isAgentVerificationRefusal(agentRead.failure?.error)
  const main = (
    <View>
      <SheetHeader
        title={
          section
            ? sectionTitle(section, t)
            : row
              ? t('automations.mobile.editAutomation', 'Edit automation')
              : t('automations.mobile.newAutomation', 'New automation')
        }
        subtitle={section ? current?.name : undefined}
        leading={{
          label: t('automations.mobile.cancel', 'Cancel'),
          onPress: () => leave(props.onClose),
          disabled: props.busy
        }}
        trailing={{
          label: row ? t('common.save', 'Save') : t('automations.mobile.add', 'Add'),
          onPress: submit,
          disabled: !ready || !props.connected || (row !== undefined && !changed),
          busy: props.busy
        }}
      />
      <View style={[styles.content, section && styles.sectionOnly]}>
        {hostOutdated ? (
          <ListGroup>
            <HostUpdateNotice
              variant="row"
              feature={t(
                'automations.mobile.agentVerificationNeedsNewerOrca',
                'Checking this project’s agents needs a newer version.'
              )}
            />
          </ListGroup>
        ) : note ? (
          <SettingsNote error>{note}</SettingsNote>
        ) : null}
        {!hostOutdated && ((error && !settled) || agentError) ? (
          <ListGroup>
            <ListRow
              title={t('automations.mobile.refresh', 'Refresh')}
              accent
              disabled={props.busy || !props.connected}
              onPress={() =>
                error && !settled ? setReload((value) => value + 1) : agentRead.retry()
              }
            />
          </ListGroup>
        ) : null}
        {section === undefined || section === 'prompt' ? (
          // One group like the New bot sheet's: the placeholders name the fields.
          <ListGroup>
            {section === undefined ? (
              <TextField
                key="name"
                value={draft.name}
                onChangeText={(name) => change({ name })}
                placeholder={t('automations.mobile.name', 'Name')}
                editable={!props.busy}
                autoFocus={row === undefined}
                accessibilityLabel={t('automations.mobile.name', 'Name')}
                returnKeyType="next"
                style={groupFieldStyles.line}
              />
            ) : null}
            {section === undefined ? savedTextChanged('name') : null}
            <MessageBox
              key="prompt"
              value={draft.prompt}
              onChangeText={(prompt) => change({ prompt })}
              placeholder={t('automations.botTarget.prompt', 'What should it do?')}
              editable={!props.busy}
              accessibilityLabel={t('automations.botTarget.prompt', 'What should it do?')}
              style={groupFieldStyles.lines}
            />
            {savedTextChanged('prompt')}
          </ListGroup>
        ) : null}
        {section === undefined || section === 'where' ? (
          <>
            {section === undefined ? (
              <SectionHeader title={t('automations.mobile.where', 'Where')} />
            ) : null}
            {whereRows}
            {noAgents ? (
              <SettingsNote>
                {t(
                  'automations.mobile.installAndEnableAnAgentOnThisHostThenRetry',
                  'Install and enable an agent on this host, then retry.'
                )}
              </SettingsNote>
            ) : null}
          </>
        ) : null}
        {section === undefined || section === 'when' ? (
          <>
            {section === undefined ? (
              <SectionHeader title={t('automations.botTarget.when', 'When')} />
            ) : null}
            <BotAutomationWhenRows
              draft={{ eventsOnly: false, rrule: draft.rrule }}
              hasEvents={false}
              change={(patch) =>
                patch.rrule === undefined ? undefined : change({ rrule: patch.rrule })
              }
              onSetUpEvents={null}
              present={present}
              disabled={locked}
            />
            {section === 'when' ? (
              <ListGroup style={styles.advanced}>
                <AutomationTimeZoneRow
                  draft={draft}
                  change={change}
                  present={present}
                  disabled={locked}
                />
              </ListGroup>
            ) : null}
          </>
        ) : null}
        {section === undefined ? (
          <ListGroup style={styles.advanced}>
            <ListRow
              title={t('automations.mobile.advanced', 'Advanced')}
              navigates
              disabled={disabled}
              onPress={() => pager.open('advanced')}
            />
          </ListGroup>
        ) : null}
      </View>
    </View>
  )
  const page =
    pager.page === 'advanced' ? (
      <View>
        <SheetHeader
          title={t('automations.mobile.advanced', 'Advanced')}
          onBack={{ label: t('automations.mobile.back', 'Back'), onPress: pager.close }}
        />
        <AutomationAdvancedRows
          draft={draft}
          change={change}
          present={present}
          disabled={disabled}
          extraArgs={props.capabilities.includes(AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY)}
        />
      </View>
    ) : null
  return (
    <BottomDrawer
      visible={props.visible}
      dismissible={!props.busy && !changed}
      onDismissBlocked={props.busy ? undefined : () => leave(props.onClose)}
      onClose={props.onClose}
      onAfterClose={() => {
        pager.forget()
        props.onAfterClose()
      }}
    >
      <OptionPager pager={pager} main={main} page={page} />
    </BottomDrawer>
  )
}

function filledIn(draft: AutomationDraft): boolean {
  return (
    draft.name.trim() !== '' &&
    draft.prompt.trim() !== '' &&
    draft.agentId !== null &&
    (draft.workspaceMode !== 'existing' || draft.workspaceId !== '')
  )
}

function sectionTitle(section: AutomationEditorSection, t: Translate): string {
  if (section === 'prompt') {
    return t('automations.mobile.instructions', 'Instructions')
  }
  return section === 'where'
    ? t('automations.mobile.where', 'Where')
    : t('automations.mobile.schedule', 'Schedule')
}

const stylesSheet = themedStyleSheet(() => ({
  content: { gap: spacing.sm, paddingBottom: spacing.xl },
  sectionOnly: { paddingTop: spacing.xs },
  advanced: { marginTop: spacing.sm }
}))
