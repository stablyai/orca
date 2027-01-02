import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type HostInstance,
  type TextInputInstance
} from 'react-native'
import { ChevronDown, Plus } from 'lucide-react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { ComposerSendButton } from '../../components/composer-input/ComposerSendButton'
import { HostOfflineBanner } from '../../components/host-connection/HostOfflineBanner'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { SmartNameSelectionKind } from '../source-selection/mobile-composer-source-types'
import { launcherStylesSheet } from './launcher-styles'
import { useLauncherFrame } from './launcher-frame'
import type { LauncherDictation } from './launcher-dictation'
import { LauncherMachineMenu } from './LauncherMachineMenu'
import { LauncherMentionedBots } from './LauncherMentionedBots'
import { LauncherSetupAsk } from './LauncherSetupAsk'
import { LauncherTags } from './LauncherTags'
import type { MobilePastedImages } from '../../session/native-chat/composer/attachments/mobile-native-chat-composer-paste'
import { LauncherTextField } from './LauncherTextField'
import { LauncherMachineLabel, LauncherWhereRow } from './LauncherWhereRow'
import { MIN_ROOMY_HEIGHT, useLauncherTextLines, WHERE_ROW_HEIGHT } from './use-launcher-text-lines'
import type { LauncherBot } from './use-launcher-bots'

// Focusing sooner shows a caret without the keyboard, as MobileSearchField found.
const FOCUS_DELAY_MS = 120

export type LauncherMenu = 'project' | 'place' | 'attach'

export type LauncherTag = {
  key: string
  kind: 'file' | 'image' | 'upload' | 'note' | SmartNameSelectionKind
  label: string
  onPress?: () => void
  onRemove?: () => void
}

export type LauncherBoxModel = {
  text: string
  onTextChange: (text: string) => void
  onPasteImages?: (paste: MobilePastedImages) => void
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
  runTarget: {
    label: string
    icon: ReactNode
    onPress: (() => void) | undefined
    /** Not the paired computer itself. */
    remote: boolean
    /** Every host the project can run on from this computer. */
    choices: readonly {
      hostId: string
      label: string
      local: boolean
      checked: boolean
      installationId?: string
      onPick: () => void
    }[]
  } | null
  details: { changed: boolean; onPress: () => void } | null
  tags: readonly LauncherTag[]
  setupAsk: {
    command: string
    decision: 'run' | 'skip' | null
    onDecide: (decision: 'run' | 'skip') => void
  } | null
  attach: { groups: ActionSheetAction[][]; busy: boolean } | null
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
  const attach = useRef<HostInstance>(null)
  const typing = useRef(useWindowDimensions().height >= MIN_ROOMY_HEIGHT)
  return {
    typing,
    menu,
    setMenu,
    menuAnchors: { project, place, attach } satisfies LauncherMenuAnchors
  }
}

/** The sheet behind every +: where it goes on top, then one field with the task, what to add, who does it, mic and Start. */
export function LauncherBox({
  model,
  anchors,
  active,
  waitingForProjects,
  loadingProjects,
  offline,
  typing,
  below
}: {
  model: LauncherBoxModel
  anchors: LauncherMenuAnchors
  /** False while a sheet covers it. */
  active: boolean
  waitingForProjects: boolean
  loadingProjects: boolean
  /** Why Start is off while a computer is out. */
  offline: Parameters<typeof HostOfflineBanner>[0]
  typing: RefObject<boolean>
  /** What went wrong or has to happen first; the text gives way to it. */
  below: ReactNode
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const inputRef = useRef<TextInputInstance>(null)
  const keepsKeyboard = useKeyboardPersistingTaps('handled')
  const { project, place, details, submit, agent, setupAsk } = model
  const machine = useLauncherFrame()?.machine
  const locked = submit.busy
  // Sending empties the draft before the sheet has closed over it.
  const tagWords = model.tags.map(({ key, kind, label }) => [key, kind, label])
  const words = JSON.stringify([model.text, tagWords])
  const [kept, setKept] = useState({ words, text: model.text, tags: model.tags })
  if (!locked && kept.words !== words) {
    setKept({ words, text: model.text, tags: model.tags })
  }
  const { text, tags } = locked ? kept : model
  const [aboveText, setAboveText] = useState<number>(WHERE_ROW_HEIGHT)
  const [tagsHeight, setTagsHeight] = useState(0)
  const [belowText, setBelowText] = useState(0)
  const lines = useLauncherTextLines(aboveText + tagsHeight + belowText)
  // On a phone held sideways only the task and Start fit over the keyboard.
  const short = useWindowDimensions().height < MIN_ROOMY_HEIGHT
  const typingSideways = useKeyboardOcclusion() > 0 && short
  // Ready to type on open, and again after a sheet that was opened while typing.
  useEffect(() => {
    if (!active || !typing.current) {
      return
    }
    const timer = setTimeout(() => {
      typing.current = false
      inputRef.current?.focus()
    }, FOCUS_DELAY_MS)
    return () => clearTimeout(timer)
  }, [active, typing])
  const leaving = (open: () => void) => () => {
    typing.current = inputRef.current?.isFocused() ?? false
    open()
  }
  const agentLabel = t('newWorkspace.launcher.agent', 'Agent and model: {{name}}', {
    name: [agent.label, agent.detail].filter(Boolean).join(' ')
  })
  return (
    <View ref={keepsKeyboard}>
      <View onLayout={(event) => setAboveText(event.nativeEvent.layout.height)}>
        {typingSideways ? null : waitingForProjects ? (
          <View style={{ minHeight: WHERE_ROW_HEIGHT }}>
            <LauncherMachineLabel disabled={locked} />
          </View>
        ) : machine || project || place || details ? (
          <LauncherWhereRow model={model} anchors={anchors} leaving={leaving} />
        ) : null}
        {setupAsk && !(typingSideways && setupAsk.decision) ? (
          <LauncherSetupAsk ask={setupAsk} locked={locked} />
        ) : null}
      </View>

      <View style={styles.field}>
        <View onLayout={(event) => setTagsHeight(event.nativeEvent.layout.height)}>
          {tags.length > 0 ? <LauncherTags tags={tags} locked={locked} leaving={leaving} /> : null}
        </View>
        <LauncherTextField
          inputRef={inputRef}
          text={text}
          onTextChange={model.onTextChange}
          onPasteImages={active ? model.onPasteImages : undefined}
          placeholder={model.placeholder}
          takesText={model.takesText}
          lines={lines}
          waitingForProjects={waitingForProjects}
          locked={locked}
          dictation={model.dictation}
          controls={
            waitingForProjects ? (
              loadingProjects && !offline.state ? (
                <Text style={styles.agentText} numberOfLines={1}>
                  {t('components.newWorktreeFormSheet.loadingProjects', 'Loading projects…')}
                </Text>
              ) : null
            ) : model.mentioned ? (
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
                {model.attach ? (
                  <Pressable
                    style={({ pressed }) => [
                      styles.addButton,
                      pressed && styles.pressed,
                      model.attach?.busy && styles.disabled
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      'newWorkspace.launcher.add',
                      'Add files, issues and more'
                    )}
                    ref={anchors.attach}
                    disabled={locked || model.attach.busy}
                    hitSlop={3}
                    onPress={leaving(() => model.onMenuChange('attach'))}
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
                  <View style={styles.fixed}>
                    <ChevronDown size={13} color={colors.textMuted} strokeWidth={2.2} />
                  </View>
                </Pressable>
              </>
            )
          }
          send={
            <ComposerSendButton
              onPress={submit.onPress}
              canSend={!waitingForProjects && submit.enabled}
              sending={submit.busy}
              label={submit.label}
              onCard
            />
          }
        />
      </View>
      <View onLayout={(event) => setBelowText(event.nativeEvent.layout.height)}>
        <HostOfflineBanner {...offline} />
        {below}
      </View>
    </View>
  )
}

/** The box's short menus, drawn beside the sheets so the keyboard stays up under them. */
export function LauncherMenus({
  model: { menu, onMenuChange, project, place, attach, runTarget },
  anchors
}: {
  model: LauncherBoxModel
  anchors: LauncherMenuAnchors
}) {
  const keyboardInset = useKeyboardOcclusion()
  const onClose = () => onMenuChange(null)
  return (
    <>
      <LauncherMachineMenu runTarget={runTarget} />
      <PullDownMenu
        visible={menu === 'attach' && !!attach}
        anchorRef={anchors.attach}
        align="start"
        groups={attach?.groups ?? []}
        wrapLabels
        keyboardInset={keyboardInset}
        onClose={onClose}
      />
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
        stacked
        keyboardInset={keyboardInset}
        onClose={onClose}
      />
    </>
  )
}

export function LauncherAgentIcon({ agentId }: { agentId: string }) {
  return <MobileAgentIcon agentId={agentId} size={16} />
}
