import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type HostInstance,
  type StyleProp,
  type TextInputInstance,
  type ViewStyle
} from 'react-native'
import { ChevronDown, Plus, Settings2, X } from 'lucide-react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { ComposerSendButton } from '../../components/composer-input/ComposerSendButton'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { runAfterInteractions } from '../../platform/after-interactions'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { launcherStylesSheet } from './launcher-styles'
import type { LauncherDictation } from './launcher-dictation'
import { LauncherMentionedBots } from './LauncherMentionedBots'
import { LauncherTextField } from './LauncherTextField'
import type { LauncherBot } from './use-launcher-bots'

// Focusing sooner shows a caret without the keyboard, as MobileSearchField found.
const FOCUS_DELAY_MS = 120
// On a phone held sideways the keyboard would cover where the task goes.
const MIN_AUTOFOCUS_HEIGHT = 430

export type LauncherMenu = 'project' | 'place'

export type LauncherBoxModel = {
  text: string
  onTextChange: (text: string) => void
  placeholder: string
  /** The bots an `@` being typed could mean; null while there are none. */
  mentioned: {
    bots: readonly LauncherBot[]
    onPick: (botKey: string) => void
  } | null
  /** A blank terminal takes no task; what was typed comes back with the next agent. */
  takesText: boolean
  dictation: LauncherDictation
  project: { label: string; badgeColor: string | null; menu: () => ActionSheetAction[][] } | null
  /** Null while a bot or a project group fixes where it goes. */
  place: {
    label: string
    icon: ReactNode
    menu: (() => ActionSheetAction[][]) | null
  } | null
  /** Named only when it isn't obvious: another computer, or a choice of them. */
  runTarget: { label: string; icon: ReactNode; onPress: (() => void) | undefined } | null
  details: { changed: boolean; onPress: () => void } | null
  tags: readonly { key: string; label: string; onPress?: () => void; onRemove?: () => void }[]
  setupAsk: {
    command: string
    decision: 'run' | 'skip' | null
    onDecide: (decision: 'run' | 'skip') => void
  } | null
  onAdd: (() => void) | null
  agent: {
    label: string
    /** The effort picked with the model. */
    detail?: string
    icon: ReactNode
    onPress: () => void
    disabled: boolean
  }
  submit: {
    /** Read out; the button itself is an arrow. */
    label: string
    enabled: boolean
    busy: boolean
    onPress: () => void
  }
  menu: LauncherMenu | null
  onMenuChange: (menu: LauncherMenu | null) => void
}

export type LauncherMenuAnchors = Record<LauncherMenu, RefObject<HostInstance | null>>

/** Which short menu is open, and the labels they open from. */
export function useLauncherMenu() {
  const [menu, setMenu] = useState<LauncherMenu | null>(null)
  const project = useRef<HostInstance>(null)
  const place = useRef<HostInstance>(null)
  return { menu, setMenu, menuAnchors: { project, place } satisfies LauncherMenuAnchors }
}

/** The one box behind every +: what to add and who does it on the left, mic and Start on the right, where it goes underneath. */
export function LauncherBox({
  model,
  anchors,
  active
}: {
  model: LauncherBoxModel
  anchors: LauncherMenuAnchors
  /** False while a sheet covers it. */
  active: boolean
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const inputRef = useRef<TextInputInstance>(null)
  const keepsKeyboard = useKeyboardPersistingTaps('handled')
  const { project, place, runTarget, details, submit, agent, setupAsk } = model
  const { menu, onMenuChange } = model
  const locked = submit.busy
  // Ready to type on open, and again after a sheet that was opened while typing.
  const typing = useRef(useWindowDimensions().height >= MIN_AUTOFOCUS_HEIGHT)
  useEffect(() => {
    if (!active || !typing.current) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const task = runAfterInteractions(() => {
      timer = setTimeout(() => {
        typing.current = false
        inputRef.current?.focus()
      }, FOCUS_DELAY_MS)
    })
    return () => {
      task.cancel()
      clearTimeout(timer)
    }
  }, [active])
  const leaving = (open: () => void) => () => {
    typing.current = inputRef.current?.isFocused() ?? false
    open()
  }
  const agentLabel = t('newWorkspace.launcher.agent', 'Agent and model: {{name}}', {
    name: [agent.label, agent.detail].filter(Boolean).join(' ')
  })
  const openMenu = (next: LauncherMenu) => leaving(() => onMenuChange(next))
  return (
    <View ref={keepsKeyboard}>
      {model.tags.length > 0 ? (
        <View style={styles.tags}>
          {model.tags.map((tag) => (
            <View key={tag.key} style={styles.tag}>
              <Pressable
                onPress={tag.onPress && leaving(tag.onPress)}
                disabled={!tag.onPress || locked}
                accessibilityRole={tag.onPress ? 'button' : undefined}
                style={styles.tagPress}
              >
                <Text style={styles.tagText} numberOfLines={1}>
                  {tag.label}
                </Text>
              </Pressable>
              {tag.onRemove ? (
                <Pressable
                  style={styles.tagRemove}
                  onPress={tag.onRemove}
                  disabled={locked}
                  accessibilityRole="button"
                  accessibilityLabel={t('newWorkspace.launcher.removeTag', 'Remove {{name}}', {
                    name: tag.label
                  })}
                >
                  <X size={15} color={colors.skillToken} strokeWidth={2.2} />
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      <LauncherTextField
        inputRef={inputRef}
        text={model.text}
        onTextChange={model.onTextChange}
        placeholder={model.placeholder}
        takesText={model.takesText}
        locked={locked}
        dictation={model.dictation}
        controls={
          model.mentioned ? (
            <>
              {/* Still who Start sends it to, until a bot is picked. */}
              {agent.icon ? (
                <Pressable
                  style={({ pressed }) => [styles.agentIconButton, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={agentLabel}
                  disabled={agent.disabled || locked}
                  onPress={leaving(agent.onPress)}
                >
                  {agent.icon}
                </Pressable>
              ) : null}
              <LauncherMentionedBots {...model.mentioned} disabled={locked} />
            </>
          ) : (
            <>
              {model.onAdd ? (
                <Pressable
                  style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={t('newWorkspace.launcher.add', 'Add an issue, PR or branch')}
                  disabled={locked}
                  hitSlop={3}
                  onPress={leaving(model.onAdd)}
                >
                  <Plus size={19} color={colors.textPrimary} strokeWidth={2} />
                </Pressable>
              ) : null}
              <Pressable
                style={({ pressed }) => [
                  styles.agentButton,
                  pressed && styles.pressed,
                  agent.disabled && styles.disabled
                ]}
                accessibilityRole="button"
                accessibilityLabel={agentLabel}
                disabled={agent.disabled || locked}
                hitSlop={3}
                onPress={leaving(agent.onPress)}
              >
                {agent.icon ? <View style={styles.fixed}>{agent.icon}</View> : null}
                <Text style={styles.agentText} numberOfLines={1}>
                  {agent.label}
                  {agent.detail ? <Text style={styles.agentDetail}> {agent.detail}</Text> : null}
                </Text>
              </Pressable>
            </>
          )
        }
        send={
          <ComposerSendButton
            onPress={submit.onPress}
            canSend={submit.enabled}
            sending={submit.busy}
            label={submit.label}
          />
        }
      />

      {setupAsk ? (
        <View style={styles.ask}>
          <View style={styles.askCopy}>
            <Text style={styles.askTitle}>
              {t('newWorkspace.launcher.setupAsk', 'Run the setup script?')}
            </Text>
            {/* In full: this is what runs on the computer. */}
            <Text style={styles.askCommand}>{setupAsk.command}</Text>
          </View>
          <View style={styles.askChoices}>
            {(['run', 'skip'] as const).map((decision) => {
              const picked = setupAsk.decision === decision
              const label =
                decision === 'run'
                  ? t('newWorkspace.launcher.setupRun', 'Run')
                  : t('newWorkspace.launcher.setupSkip', 'Skip')
              return (
                <Pressable
                  key={decision}
                  style={({ pressed }) => [
                    styles.askChoice,
                    picked && styles.askChoicePicked,
                    pressed && styles.pressed
                  ]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: picked }}
                  accessibilityLabel={label}
                  disabled={locked}
                  onPress={() => setupAsk.onDecide(decision)}
                >
                  <Text style={[styles.askChoiceText, picked && styles.askChoiceTextPicked]}>
                    {label}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>
      ) : null}

      {project || place || details ? (
        <View style={[styles.whereRow, runTarget && styles.whereRowWraps]}>
          {project ? (
            <WhereLabel
              anchorRef={anchors.project}
              accessibilityLabel={t('newWorkspace.launcher.projectLabel', 'Project: {{name}}', {
                name: project.label
              })}
              label={project.label}
              nameStyle={runTarget ? styles.whereProjectWraps : styles.whereProject}
              icon={
                <View
                  style={[styles.dot, { backgroundColor: project.badgeColor ?? colors.textMuted }]}
                />
              }
              open={menu === 'project'}
              disabled={locked}
              onPress={openMenu('project')}
            />
          ) : null}
          {runTarget ? (
            <WhereLabel
              accessibilityLabel={t('newWorkspace.launcher.runsOn', 'Runs on {{name}}', {
                name: runTarget.label
              })}
              label={runTarget.label}
              icon={runTarget.icon}
              disabled={locked}
              onPress={runTarget.onPress && leaving(runTarget.onPress)}
            />
          ) : null}
          <View style={styles.whereEnd}>
            {place ? (
              <WhereLabel
                anchorRef={anchors.place}
                accessibilityLabel={t('newWorkspace.launcher.startIn', 'Start in: {{name}}', {
                  name: place.label
                })}
                label={place.label}
                icon={place.icon}
                open={menu === 'place'}
                disabled={locked}
                onPress={place.menu ? openMenu('place') : undefined}
              />
            ) : null}
            {details ? (
              <Pressable
                style={({ pressed }) => [styles.detailsButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={
                  details.changed
                    ? t('newWorkspace.launcher.detailsChanged', 'Workspace settings, changed')
                    : t('newWorkspace.launcher.details', 'Workspace settings')
                }
                disabled={locked}
                hitSlop={4}
                onPress={leaving(details.onPress)}
              >
                <Settings2 size={18} color={colors.textSecondary} strokeWidth={2} />
                {details.changed ? <View style={styles.changedDot} /> : null}
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  )
}

/** The box's short menus, drawn beside the sheets so the keyboard stays up under them. */
export function LauncherMenus({
  model: { menu, onMenuChange, project, place },
  anchors
}: {
  model: LauncherBoxModel
  anchors: LauncherMenuAnchors
}) {
  const keyboardInset = useKeyboardOcclusion()
  const onClose = () => onMenuChange(null)
  return (
    <>
      <PullDownMenu
        visible={menu === 'project' && project !== null}
        anchorRef={anchors.project}
        align="start"
        groups={project?.menu ?? []}
        keyboardInset={keyboardInset}
        onClose={onClose}
      />
      <PullDownMenu
        visible={menu === 'place' && !!place?.menu}
        anchorRef={anchors.place}
        align="start"
        groups={place?.menu ?? []}
        keyboardInset={keyboardInset}
        onClose={onClose}
      />
    </>
  )
}

function WhereLabel({
  anchorRef,
  label,
  accessibilityLabel,
  icon,
  open = false,
  nameStyle,
  disabled,
  onPress
}: {
  anchorRef?: RefObject<HostInstance | null>
  label: string
  accessibilityLabel: string
  icon: ReactNode
  open?: boolean
  nameStyle?: StyleProp<ViewStyle>
  disabled: boolean
  onPress: (() => void) | undefined
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  return (
    <Pressable
      ref={anchorRef}
      style={({ pressed }) => [
        styles.whereLabel,
        nameStyle,
        (open || pressed) && styles.whereLabelOpen
      ]}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={onPress ? { expanded: open } : undefined}
      disabled={!onPress || disabled}
      onPress={onPress}
    >
      <View style={styles.fixed}>{icon}</View>
      <Text style={styles.whereText} numberOfLines={1}>
        {label}
      </Text>
      {onPress ? (
        <View style={styles.fixed}>
          <ChevronDown size={13} color={colors.textMuted} strokeWidth={2.2} />
        </View>
      ) : null}
    </Pressable>
  )
}

export function LauncherAgentIcon({ agentId }: { agentId: string }) {
  return <MobileAgentIcon agentId={agentId} size={16} />
}
