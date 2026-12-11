import { useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Keyboard, Platform, View } from 'react-native'
import { Clock } from 'lucide-react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { ListGroup, LIST_LEADING_INSET, SectionHeader } from '../../../../components/list/ListGroup'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMoreModelsShown } from './use-more-models-shown'
import {
  MobileNativeChatModelSearchList,
  modelListNeedsSearch
} from './MobileNativeChatModelSearchList'
import {
  sessionOptionDispatchUnconfirmed,
  type SessionOptionDescriptor,
  type SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  nativeChatModelPillLabel,
  nativeChatOptionValuesLabel,
  nativeChatSessionOptionDisabledReason,
  nativeChatSessionOptionLabel
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import { mobileNativeChatSessionOptionSay } from './native-chat-session-option-copy'
import {
  mobileDeferredPermissionSummary,
  mobileEffectivePermissionValue,
  mobileReportedPermissionAccessibleValue,
  mobileSessionOptionSummaryValue
} from './mobile-native-chat-session-option-labels'
import {
  descriptorRowElements,
  ModelPill,
  SessionOptionCaption,
  SessionOptionLockCaption
} from './MobileNativeChatSessionOptionRows'
import { sortNativeChatSessionOptions } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import {
  permissionChoiceColor,
  permissionChoiceLeading,
  permissionModeIcon
} from './mobile-native-chat-permission-mode-icons'
import type { MobileNativeChatSessionOptionsController } from './use-mobile-native-chat-session-options'
import { sessionOptionPickerStylesSheet as stylesSheet } from './mobile-native-chat-session-option-picker-styles'
import {
  MobileNativeChatContextSection,
  type MobileNativeChatContext
} from '../../composer/commands/MobileNativeChatContextUsage'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import {
  AGENT_SWITCH_PAGE,
  agentSwitchPending,
  agentSwitchPillPrimary,
  useAgentSwitchPageGuard,
  MobileNativeChatAgentSwitchPage,
  MobileNativeChatAgentSwitchPendingCaption,
  MobileNativeChatAgentSwitchRow
} from './MobileNativeChatAgentSwitchList'
import { optionRow } from './MobileNativeChatSessionOptionHomeRow'

export type MobileNativeChatPickerPresentation = { page: string | null; refocus: boolean }

/** The sheet's first page: every option at a glance. Other pages are a descriptor's id. */
const SESSION_OPTIONS_HOME = '\u0000options'

export type MobileNativeChatSessionOptionPickersProps = {
  controller: MobileNativeChatSessionOptionsController
  // Mid-turn terminal model commands would interleave with agent output.
  isWorking: boolean
  // Block applies during composer send: the host’s body/Enter delay could submit the setting as prompt text.
  sendInFlight?: boolean
}

type PresentationProps = {
  /** The sheet's title: the agent's name. */
  title?: string
  context?: MobileNativeChatContext
  presentation: MobileNativeChatPickerPresentation | null
  onNavigate: (page: string | null) => void
  onDrawerOpen: (page: string) => void
  onDrawerAfterClose?: () => void
}

export function MobileNativeChatSessionOptionPickers({
  controller,
  isWorking,
  sendInFlight = false,
  title,
  context,
  presentation,
  onNavigate,
  onDrawerOpen,
  onDrawerAfterClose
}: MobileNativeChatSessionOptionPickersProps & PresentationProps): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const say = mobileNativeChatSessionOptionSay(t)
  const open = presentation?.page != null
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open && !wasOpen.current) {
      controller.optionSurface?.demandModelCatalog?.()
    }
    wasOpen.current = open
  }, [open, controller.optionSurface])
  const { pendingId } = controller
  const snapshot = controller.snapshot.filter((descriptor) => descriptor.id !== 'interactionMode')
  const agentSwitch = controller.agentSwitch ?? null
  // While a switch waits, the old agent's model and effort are not what the next message runs.
  const switchPending = agentSwitchPending(agentSwitch)
  const hasControls = snapshot.some((descriptor) => descriptor.settable) || agentSwitch !== null
  const canOpen = !sendInFlight && pendingId === null && hasControls
  useEffect(() => {
    if (open && !hasControls) {
      onNavigate(null)
    }
  }, [open, hasControls, onNavigate])
  const model = snapshot.find((descriptor) => descriptor.category === 'model')
  const moreModels = useMoreModelsShown(model)
  const permission = snapshot.find(
    (descriptor) => descriptor.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
  )
  const homeView = hasControls && presentation?.page === SESSION_OPTIONS_HOME
  const activeDescriptor = hasControls
    ? snapshot.find((descriptor) => descriptor.id === presentation?.page)
    : undefined
  const permissionView = activeDescriptor !== undefined && activeDescriptor === permission
  const agentView = agentSwitch !== null && presentation?.page === AGENT_SWITCH_PAGE
  // Decided on arriving at a page and kept through the close, so a listing landing mid-visit never swaps the sheet's layout.
  const page = presentation?.page ?? null
  const [searchLayout, setSearchLayout] = useState<{ page: string | null; search: boolean }>({
    page: null,
    search: false
  })
  if (page !== null && page !== searchLayout.page && (homeView || activeDescriptor !== undefined)) {
    setSearchLayout({
      page,
      search:
        activeDescriptor !== undefined && activeDescriptor === model && modelListNeedsSearch(model)
    })
  }
  const searchSheet = searchLayout.search
  const modelSearchView =
    searchSheet && activeDescriptor !== undefined && activeDescriptor === model
  // Permission mode and structured picks apply to the next send, so only the rest lock mid-turn.
  const locksMidTurn = (descriptor: SessionOptionDescriptor | undefined): boolean =>
    descriptor !== undefined &&
    descriptor !== permission &&
    descriptor.transport !== 'agent-session'
  const options = sortNativeChatSessionOptions(snapshot).filter(
    (descriptor) => descriptor !== model && descriptor !== permission
  )
  const homeRows = switchPending ? [] : [...(model ? [model] : []), ...options]
  const showWorkingNotice =
    isWorking && (homeView ? homeRows.some(locksMidTurn) : locksMidTurn(activeDescriptor))

  useEffect(() => {
    if (Platform.OS === 'ios' && showWorkingNotice) {
      // Queued announcements cannot be canceled when the picker closes or changes pages.
      AccessibilityInfo.announceForAccessibilityWithOptions(
        translate(
          'chat.sessionOptionPickers.workingAnnouncement',
          'Agent is working. Model settings unlock when this turn finishes.'
        ),
        { queue: false }
      )
    }
  }, [showWorkingNotice])

  useAgentSwitchPageGuard(presentation?.page ?? null, agentSwitch, onNavigate)
  const fallback = permission ?? options[0]
  if (!fallback && !model && !agentSwitch) {
    return null
  }
  const busy = pendingId !== null || sendInFlight
  const locked = (descriptor: SessionOptionDescriptor): boolean =>
    busy || (isWorking && locksMidTurn(descriptor))
  const reason = nativeChatSessionOptionDisabledReason(activeDescriptor?.disabledReason, say)
  // An Own chat looks like the mode its agent reports, as an explicit pick of that mode would.
  const permissionValue = mobileEffectivePermissionValue(permission)
  const permissionColor = permissionChoiceColor(colors, permissionValue)
  const permissionIcon = !model && permissionValue ? permissionModeIcon(permissionValue) : undefined
  const primary = agentSwitchPillPrimary(
    agentSwitch,
    model
      ? nativeChatModelPillLabel(model, say)
      : fallback
        ? mobileSessionOptionSummaryValue(fallback, t)
        : ''
  )
  const permissionDeferred = permission
    ? mobileDeferredPermissionSummary(permission, t)?.full
    : null
  const permissionReported = mobileReportedPermissionAccessibleValue(permission, t)
  // The model pill names permission only to warn; a reported Full access also says it comes from the settings.
  const modelPermission = permissionDeferred ?? (permissionColor ? permissionReported : undefined)
  const secondary = (model && !switchPending && nativeChatOptionValuesLabel(options, say)) || null
  // The pill shows only the model; its spoken name still carries effort and the permission it warns about.
  const modelValue = [primary, secondary, model && modelPermission].filter(Boolean).join(' ')

  const closePicker = (): void => onNavigate(null)
  const goHome = (): void => onNavigate(SESSION_OPTIONS_HOME)
  const applyOption = (descriptor: SessionOptionDescriptor, value: SessionOptionValue): void => {
    // A permission report can match a new explicit pick while the saved intent is Own.
    if (
      descriptor !== permission &&
      descriptor.valueSource !== 'unknown' &&
      descriptor.valueSource !== 'default' &&
      descriptor.kind.type === 'select' &&
      (descriptor.fallbackModel ?? descriptor.kind.currentValue) === value
    ) {
      return
    }
    // Permission's write may wait behind agent startup, so its own page returns home at once.
    if (descriptor === permission && permissionView) {
      goHome()
    }
    void controller.setOption(descriptor.id, value).then((applied) => {
      if (applied && descriptor !== permission) {
        goHome()
      }
    })
  }
  const invokeAction = (descriptor: SessionOptionDescriptor): void => {
    void controller.invokeAction(descriptor.id).then((invoked) => {
      if (invoked) {
        closePicker()
      }
    })
  }
  const compact = context?.onCompact

  return (
    <View style={styles.pillSlot}>
      <ModelPill
        primary={primary}
        warning={permissionColor !== undefined}
        icon={permissionIcon}
        leading={controller.heldPick || switchPending ? Clock : undefined}
        accessibleName={
          switchPending
            ? t(
                'chat.agentSwitch.pillLabel',
                'Agent, switching to {{agent}} on your next message',
                {
                  agent: primary
                }
              )
            : model
              ? permissionColor && !modelPermission
                ? t(
                    'chat.sessionOptionPickers.modelFullAccessLabel',
                    'Model, {{value}}, full access',
                    {
                      value: modelValue
                    }
                  )
                : t('chat.sessionOptionPickers.modelLabel', 'Model, {{value}}', {
                    value: modelValue
                  })
              : t('chat.sessionOptionPickers.permissionsLabel', 'Permissions, {{value}}', {
                  value: permissionDeferred ?? permissionReported ?? primary
                })
        }
        disabled={!canOpen}
        onPress={() => {
          if (!canOpen) {
            return
          }
          onDrawerOpen(SESSION_OPTIONS_HOME)
          Keyboard.dismiss()
        }}
      />
      <BottomDrawer
        visible={homeView || agentView || activeDescriptor !== undefined}
        // Each page opens at its top, not at the last page's scroll.
        scrollResetKey={presentation?.page ?? null}
        // A searchable list holds its own scroll and keeps a fixed height, so the keyboard and filtering never resize it.
        fillAvailable={searchSheet}
        contentScrollable={!searchSheet}
        onClose={closePicker}
        onAfterClose={() => {
          moreModels.reset()
          setSearchLayout({ page: null, search: false })
          onDrawerAfterClose?.()
        }}
      >
        {homeView || agentView || activeDescriptor ? (
          <View style={[styles.sheet, searchSheet && styles.sheetFill]}>
            <View style={styles.header}>
              <SheetHeader
                title={
                  activeDescriptor
                    ? nativeChatSessionOptionLabel(activeDescriptor, say)
                    : agentView
                      ? t('chat.agentSwitch.title', 'Agent')
                      : (title ?? t('chat.sessionOptionPickers.title', 'Chat options'))
                }
                subtitle={
                  pendingId !== null
                    ? t('chat.sessionOptionPickers.applying', 'Applying…')
                    : controller.appliesOnAttach
                      ? t('chat.sessionOptionPickers.onAttach', 'Applies when the chat attaches')
                      : undefined
                }
                {...(activeDescriptor || agentView
                  ? { onBack: { label: t('common.back', 'Back'), onPress: goHome } }
                  : {})}
                trailing={{ label: t('common.done', 'Done'), onPress: closePicker }}
              />
            </View>
            <View style={styles.pageTop} />
            {agentView ? (
              <MobileNativeChatAgentSwitchPage
                agentSwitch={agentSwitch}
                disabled={busy}
                onPicked={goHome}
              />
            ) : activeDescriptor ? (
              <>
                {modelSearchView ? (
                  <MobileNativeChatModelSearchList
                    model={activeDescriptor}
                    disabled={locked(activeDescriptor)}
                    moreChoices={moreModels}
                    onSetOption={(value) => applyOption(activeDescriptor, value)}
                  />
                ) : (
                  <ListGroup separatorInset={permissionView ? LIST_LEADING_INSET : undefined}>
                    {descriptorRowElements(
                      {
                        descriptor: activeDescriptor,
                        disabled: locked(activeDescriptor),
                        onSetOption: (value) => applyOption(activeDescriptor, value),
                        onInvokeAction: () => invokeAction(activeDescriptor),
                        ...(activeDescriptor === model ? { moreChoices: moreModels } : {}),
                        ...(permissionView
                          ? {
                              choiceLeading: (value: string) =>
                                permissionChoiceLeading(colors, value)
                            }
                          : {})
                      },
                      t
                    )}
                  </ListGroup>
                )}
                {showWorkingNotice ? <SessionOptionLockCaption /> : null}
                {sessionOptionDispatchUnconfirmed(activeDescriptor) ? (
                  <SessionOptionCaption>
                    {t(
                      'chat.sessionOptionPickers.dispatchUnconfirmed',
                      'Sent to the agent — not confirmed'
                    )}
                  </SessionOptionCaption>
                ) : null}
                {permissionView && permissionDeferred ? (
                  <SessionOptionCaption>{permissionDeferred}</SessionOptionCaption>
                ) : null}
                {reason ? <SessionOptionCaption>{reason}</SessionOptionCaption> : null}
              </>
            ) : (
              <>
                {homeRows.length > 0 || agentSwitch ? (
                  <ListGroup>
                    {agentSwitch ? (
                      <MobileNativeChatAgentSwitchRow
                        agentSwitch={agentSwitch}
                        disabled={busy}
                        onOpen={() => onNavigate(AGENT_SWITCH_PAGE)}
                      />
                    ) : null}
                    {homeRows.flatMap((descriptor) =>
                      optionRow(descriptor, locked, applyOption, onNavigate, t)
                    )}
                  </ListGroup>
                ) : null}
                <MobileNativeChatAgentSwitchPendingCaption agentSwitch={agentSwitch} />
                {showWorkingNotice ? <SessionOptionLockCaption /> : null}
                {permission ? (
                  <>
                    <SectionHeader
                      title={t('chat.sessionOptionPickers.permissions', 'Permissions')}
                    />
                    <ListGroup separatorInset={LIST_LEADING_INSET}>
                      {descriptorRowElements(
                        {
                          descriptor: permission,
                          disabled: locked(permission),
                          onSetOption: (value) => applyOption(permission, value),
                          onInvokeAction: () => invokeAction(permission),
                          choiceLeading: (value: string) => permissionChoiceLeading(colors, value)
                        },
                        t
                      )}
                    </ListGroup>
                    {permissionDeferred ? (
                      <SessionOptionCaption>{permissionDeferred}</SessionOptionCaption>
                    ) : null}
                  </>
                ) : null}
                <MobileNativeChatContextSection
                  usage={context?.usage ?? null}
                  {...(compact
                    ? {
                        onCompact: () => {
                          closePicker()
                          compact()
                        }
                      }
                    : {})}
                />
              </>
            )}
          </View>
        ) : null}
      </BottomDrawer>
    </View>
  )
}
