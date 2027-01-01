import { useContext, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Keyboard, Platform, View } from 'react-native'
import {
  MobileAntigravityChatMethod,
  type AntigravityChatHost
} from './MobileAntigravityChatMethod'
import { Clock } from 'lucide-react-native'
import type { StructuredAgentSessionOptionWriteOptions } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { ListGroup, LIST_LEADING_INSET } from '../../../../components/list/ListGroup'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileModelCliUpdate } from './use-mobile-model-cli-update'
import { useMoreModelsShown } from './use-more-models-shown'
import { mobileUltracodeOptions } from './mobile-ultracode-options'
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
  SessionOptionLockCaption,
  SessionOptionSummaryRow
} from './MobileNativeChatSessionOptionRows'
import {
  MobileHarnessSwitchQueryBridge,
  MobileNativeChatAgentSubPage,
  MobileNativeChatAgentSummaryRow,
  MobileNativeChatHarnessSwitchFooter,
  resolvePickerLists,
  resolvePickerPillCopy,
  SESSION_OPTIONS_AGENT,
  sessionOptionHomeRow
} from './MobileNativeChatHarnessSwitchSection'
import { MobileNativeChatNoticeContext } from '../../transcript/notices/mobile-native-chat-notice-context'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import type {
  MobileHarnessSwitchPickerContext,
  MobileHarnessSwitchPickerData
} from './use-mobile-harness-switch-picker'
import {
  permissionChoiceColor,
  permissionChoiceLeading,
  permissionModeIcon
} from './mobile-native-chat-permission-mode-icons'
import type { MobileNativeChatSessionOptionsController } from './use-mobile-native-chat-session-options'
import { sessionOptionPickerStylesSheet as stylesSheet } from './mobile-native-chat-session-option-picker-styles'
import {
  MobileNativeChatContextRingButton,
  MobileNativeChatContextSection,
  type MobileNativeChatContext
} from '../../composer/commands/MobileNativeChatContextUsage'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../../theme/themed-styles'

export type MobileNativeChatPickerPresentation = { page: string | null; refocus: boolean }

/** The sheet's first page: every option at a glance. Other pages are a descriptor's id. */
const SESSION_OPTIONS_HOME = '\u0000options'
const SESSION_OPTIONS_CONTEXT = '\u0000context'

export type MobileNativeChatSessionOptionPickersProps = {
  antigravityHost?: AntigravityChatHost | null
  controller: MobileNativeChatSessionOptionsController
  scopeKey?: string | null
  // Mid-turn terminal model commands would interleave with agent output.
  isWorking: boolean
  // Block applies during composer send: the host’s body/Enter delay could submit the setting as prompt text.
  sendInFlight?: boolean
  harnessSwitch?: MobileStructuredHarnessSwitch | null
  harnessSwitchContext?: MobileHarnessSwitchPickerContext | null
  harnessSwitchPicker?: MobileHarnessSwitchPickerData | null
}

type PresentationProps = {
  /** The sheet's title: the agent's name. */
  title?: string
  context?: MobileNativeChatContext
  presentation: MobileNativeChatPickerPresentation | null
  onNavigate: (page: string | null) => void
  onDrawerOpen: (page: string) => void
  /** The sheet starts to leave and no other takes its place. */
  onDrawerLeave?: () => void
  onDrawerAfterClose?: () => void
}

export function MobileNativeChatSessionOptionPickers(
  props: MobileNativeChatSessionOptionPickersProps & PresentationProps
): React.JSX.Element | null {
  if (props.harnessSwitch && props.harnessSwitchContext && !props.harnessSwitchPicker) {
    return (
      <MobileHarnessSwitchQueryBridge
        harnessSwitch={props.harnessSwitch}
        context={props.harnessSwitchContext}
        sheetOpen={props.presentation?.page != null}
      >
        {(pickerData) => <PickersBody {...props} pickerData={pickerData} />}
      </MobileHarnessSwitchQueryBridge>
    )
  }
  return <PickersBody {...props} pickerData={props.harnessSwitchPicker ?? null} />
}

function PickersBody(
  props: MobileNativeChatSessionOptionPickersProps &
    PresentationProps & { pickerData: MobileHarnessSwitchPickerData | null }
): React.JSX.Element | null {
  const {
    controller,
    isWorking,
    sendInFlight = false,
    harnessSwitch = null,
    pickerData = null
  } = props
  const { title, context, presentation, onNavigate, onDrawerOpen } = props
  const { onDrawerLeave, onDrawerAfterClose } = props
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const say = mobileNativeChatSessionOptionSay(t)
  const { hostName } = useContext(MobileNativeChatNoticeContext)
  const open = presentation?.page != null
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open && !wasOpen.current) {
      controller.optionSurface?.demandModelCatalog?.()
    }
    wasOpen.current = open
  }, [open, controller.optionSurface])
  const { pendingId } = controller
  const page = presentation?.page ?? null
  const v = resolvePickerLists(controller.snapshot, harnessSwitch, pickerData, page)
  const { permission, model } = v
  const {
    homeRows,
    activeDescriptor,
    applyOption: writeOption
  } = mobileUltracodeOptions(v, open, props.scopeKey, say, setOption)
  const modelView = activeDescriptor !== undefined && activeDescriptor === model
  const modelUpdate = useMobileModelCliUpdate({
    lists: v,
    listShown: modelView,
    context: props.harnessSwitchContext,
    relist: v.switchingTarget
      ? pickerData?.demandTargetCatalog
      : controller.optionSurface?.demandModelCatalog,
    onDismissed: () => {
      onNavigate(null)
      onDrawerLeave?.()
      onDrawerAfterClose?.()
    }
  })
  const canOpen = !sendInFlight && pendingId === null && v.hasControls
  useEffect(() => {
    if (open && !v.hasControls) {
      onNavigate(null)
    }
  }, [open, v.hasControls, onNavigate])
  const moreModels = useMoreModelsShown(model)
  const homeView = v.hasControls && page === SESSION_OPTIONS_HOME
  const usage = context?.usage ?? null
  const contextView = usage !== null && page === SESSION_OPTIONS_CONTEXT
  const permissionView = activeDescriptor !== undefined && activeDescriptor === permission
  const [searchLayout, setSearchLayout] = useState<{ page: string | null; search: boolean }>({
    page: null,
    search: false
  })
  if (
    page !== null &&
    page !== searchLayout.page &&
    (homeView || contextView || v.agentView || activeDescriptor !== undefined)
  ) {
    setSearchLayout({
      page,
      search: modelView && modelListNeedsSearch(model)
    })
  }
  const searchSheet = searchLayout.search
  const modelSearchView = searchSheet && activeDescriptor === model
  const locksMidTurn = (d: SessionOptionDescriptor | undefined) =>
    d !== undefined && d !== permission && d.transport !== 'agent-session'
  const showWorkingNotice =
    isWorking && (homeView ? homeRows.some(locksMidTurn) : locksMidTurn(activeDescriptor))

  useEffect(() => {
    if (Platform.OS === 'ios' && showWorkingNotice) {
      AccessibilityInfo.announceForAccessibilityWithOptions(
        translate(
          'chat.sessionOptionPickers.workingAnnouncement',
          'Agent is working. Model settings unlock when this turn finishes.'
        ),
        { queue: false }
      )
    }
  }, [showWorkingNotice])

  if (!v.liveModel && !permission && v.liveOptions.length === 0 && !v.hasAgentSwitch) {
    return null
  }
  const busy = pendingId !== null || sendInFlight
  const locked = (d: SessionOptionDescriptor) => busy || (isWorking && locksMidTurn(d))
  const reason = nativeChatSessionOptionDisabledReason(activeDescriptor?.disabledReason, say)
  const permissionValue = mobileEffectivePermissionValue(permission)
  const permissionColor = permissionChoiceColor(colors, permissionValue)
  const permissionIcon =
    !v.switchingTarget && !v.liveModel && permissionValue
      ? permissionModeIcon(permissionValue)
      : undefined
  const deferredPermission = permission ? mobileDeferredPermissionSummary(permission, t) : null
  const permissionDeferred = deferredPermission?.full
  const permissionReported = mobileReportedPermissionAccessibleValue(permission, t)
  const { primary, accessibleName: pillAccessibleName } = resolvePickerPillCopy(
    v,
    pickerData?.targetModelLabel,
    permissionColor,
    permissionDeferred,
    permissionReported,
    say,
    t
  )

  const closePicker = (): void => onNavigate(null)
  const goHome = (): void => onNavigate(SESSION_OPTIONS_HOME)
  const applyOption = (descriptor: SessionOptionDescriptor, value: SessionOptionValue): void => {
    void writeOption(descriptor, value)
  }
  async function setOption(
    descriptor: SessionOptionDescriptor,
    value: SessionOptionValue,
    options?: StructuredAgentSessionOptionWriteOptions
  ): Promise<boolean> {
    const target = v.switchingTarget && descriptor !== permission
    // A permission report can match a new explicit pick while the saved intent is Own.
    if (
      !target &&
      descriptor !== permission &&
      descriptor.valueSource !== 'unknown' &&
      descriptor.valueSource !== 'default' &&
      descriptor.kind.type === 'select' &&
      (descriptor.fallbackModel ?? descriptor.kind.currentValue) === value
    ) {
      return false
    }
    // Permission's write may wait behind agent startup, so its own page returns home at once.
    if (descriptor === permission && permissionView) {
      goHome()
    }
    const applied = target
      ? await pickerData?.setTargetOption(descriptor.id, value)
      : await controller.setOption(descriptor.id, value, options)
    if (applied && descriptor !== permission) {
      goHome()
    }
    return applied ?? false
  }
  const invokeAction = (descriptor: SessionOptionDescriptor): void => {
    void controller.invokeAction(descriptor.id).then((invoked) => invoked && closePicker())
  }
  const sheetVisible = homeView || contextView || v.agentView || activeDescriptor !== undefined

  return (
    <View style={styles.pillSlot}>
      <ModelPill
        primary={primary}
        warning={permissionColor !== undefined}
        icon={permissionIcon}
        leading={controller.heldPick ? Clock : undefined}
        leadingElement={
          v.switchingTarget && v.pendingSwitch ? (
            <MobileAgentIcon agentId={v.pendingSwitch.agent} size={15} />
          ) : undefined
        }
        accessibleName={pillAccessibleName}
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
        visible={sheetVisible && !modelUpdate.coversPicker}
        scrollResetKey={presentation?.page ?? null}
        fillAvailable={searchSheet}
        contentScrollable={!searchSheet}
        onClose={closePicker}
        onLeave={modelUpdate.coversPicker ? undefined : onDrawerLeave}
        onAfterClose={() => {
          moreModels.reset()
          setSearchLayout({ page: null, search: false })
          if (!modelUpdate.followsPicker()) {
            onDrawerAfterClose?.()
          }
        }}
      >
        {sheetVisible ? (
          <View key={presentation?.page} style={[styles.sheet, searchSheet && styles.sheetFill]}>
            <View style={styles.header}>
              <SheetHeader
                title={
                  v.agentView
                    ? t('chat.sessionOptionPickers.agent', 'Agent')
                    : contextView
                      ? t('chat.contextUsage.title', 'Context')
                      : activeDescriptor
                        ? nativeChatSessionOptionLabel(activeDescriptor, say)
                        : (title ?? t('chat.sessionOptionPickers.title', 'Chat options'))
                }
                subtitle={
                  pendingId !== null
                    ? t('chat.sessionOptionPickers.applying', 'Applying…')
                    : controller.appliesOnAttach
                      ? t('chat.sessionOptionPickers.onAttach', 'Applies when the chat attaches')
                      : undefined
                }
                {...(v.agentView || contextView || activeDescriptor
                  ? { onBack: { label: t('common.back', 'Back'), onPress: goHome } }
                  : {})}
                leadingButton={
                  homeView && usage ? (
                    <MobileNativeChatContextRingButton
                      usage={usage}
                      onPress={() => onNavigate(SESSION_OPTIONS_CONTEXT)}
                    />
                  ) : undefined
                }
                {...(!v.agentView
                  ? {
                      trailing: {
                        label: t('common.done', 'Done'),
                        symbol: 'check',
                        onPress: closePicker
                      }
                    }
                  : {})}
              />
            </View>
            <View style={styles.pageTop} />
            {v.agentView && harnessSwitch ? (
              <MobileNativeChatAgentSubPage
                agents={v.agentList}
                harnessSwitch={harnessSwitch}
                busy={busy}
                hostName={hostName}
                inventoryFailed={pickerData?.inventoryFailed === true}
                onRetryInventory={pickerData?.retryInventory}
                onPicked={goHome}
              />
            ) : contextView ? (
              <MobileNativeChatContextSection
                usage={usage}
                onCompact={context?.onCompact}
                onClose={closePicker}
              />
            ) : activeDescriptor ? (
              <>
                {modelSearchView ? (
                  <MobileNativeChatModelSearchList
                    model={activeDescriptor}
                    disabled={locked(activeDescriptor)}
                    moreChoices={moreModels}
                    updateRow={modelUpdate.row}
                    onSetOption={(v) => applyOption(activeDescriptor, v)}
                  />
                ) : (
                  <ListGroup separatorInset={permissionView ? LIST_LEADING_INSET : undefined}>
                    {descriptorRowElements(
                      {
                        descriptor: activeDescriptor,
                        disabled: locked(activeDescriptor),
                        onSetOption: (v) => applyOption(activeDescriptor, v),
                        onInvokeAction: () => invokeAction(activeDescriptor),
                        ...(activeDescriptor === model ? { moreChoices: moreModels } : {}),
                        ...(permissionView
                          ? { choiceLeading: (v: string) => permissionChoiceLeading(colors, v) }
                          : {})
                      },
                      t
                    )}
                  </ListGroup>
                )}
                {modelView && !modelSearchView ? modelUpdate.row('') : null}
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
                {v.hasAgentSwitch || homeRows.length > 0 || permission ? (
                  <ListGroup>
                    {v.hasAgentSwitch ? (
                      <MobileNativeChatAgentSummaryRow
                        agent={v.selectedAgent ?? v.activeAgent!}
                        disabled={busy}
                        onPress={() => onNavigate(SESSION_OPTIONS_AGENT)}
                      />
                    ) : null}
                    {homeRows.flatMap((descriptor) =>
                      sessionOptionHomeRow(descriptor, locked, applyOption, onNavigate, t)
                    )}
                    {permission ? (
                      <SessionOptionSummaryRow
                        label={t('chat.sessionOptionPickers.permissions', 'Permissions')}
                        value={
                          deferredPermission?.saved ??
                          mobileSessionOptionSummaryValue(permission, t)
                        }
                        subtitle={deferredPermission?.timing}
                        accessibleValue={permissionDeferred ?? permissionReported}
                        valueColor={permissionColor}
                        disabled={locked(permission)}
                        onPress={() => onNavigate(permission.id)}
                      />
                    ) : null}
                  </ListGroup>
                ) : null}
                {homeView && !v.switchingTarget && props.antigravityHost ? (
                  <MobileAntigravityChatMethod
                    key={props.antigravityHost.hostId}
                    host={props.antigravityHost}
                    disabled={busy}
                  />
                ) : null}
                <MobileNativeChatHarnessSwitchFooter harnessSwitch={harnessSwitch} />
                {showWorkingNotice ? <SessionOptionLockCaption /> : null}
              </>
            )}
          </View>
        ) : null}
      </BottomDrawer>
      {modelUpdate.sheet}
    </View>
  )
}
