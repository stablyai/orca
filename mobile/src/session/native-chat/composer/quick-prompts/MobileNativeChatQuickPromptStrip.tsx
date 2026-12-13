import { useContext, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { Pencil, Plus, TextCursorInput } from 'lucide-react-native'
import { supportsTerminalAgentQuickCommand } from '../../../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  COMPOSER_CONTROL_SIZE,
  composerInputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { ignoreLongPressReleaseClick } from '../../../../platform/long-press-release-click'
import type { QuickCommandsSheetOpening } from '../../../../terminal/quick-commands/QuickCommandsSheet'
import { radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { QuickPromptChip } from './quick-prompt-chips'
import { QuickPromptsShownContext } from './quick-prompts-shown-context'
import { useMobileNativeChatQuickPrompts } from './use-mobile-native-chat-quick-prompts'

export function MobileNativeChatQuickPromptStrip({
  scope,
  client,
  hostId,
  worktreeId,
  repoId,
  executionHostId,
  supported,
  agent,
  onOpenQuickCommands
}: {
  scope: string | null
  client: RpcClient | null
  hostId: string
  worktreeId: string
  repoId: string | null
  executionHostId: string | null
  supported: boolean
  agent: string | null
  onOpenQuickCommands: (opening: QuickCommandsSheetOpening) => void
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const controlStyles = useThemedStyles(composerInputStylesSheet)
  const keepsFocus = useKeyboardPersistingTaps('handled')
  const { commands, chips, ready, insert } = useMobileNativeChatQuickPrompts({
    scope,
    client,
    hostId,
    worktreeId,
    repoId,
    executionHostId,
    enabled: supported
  })
  // Kept after closing so the sheet keeps its text while it slides away.
  const [preview, setPreview] = useState<{ chip: QuickPromptChip; scope: string | null } | null>(
    null
  )
  const [previewOpen, setPreviewOpen] = useState(false)
  // Hiding the composer, going offline or switching chats ends the preview: Insert writes only where it opened.
  const shown = useContext(QuickPromptsShownContext)
  const canInsert = shown && supported && scope !== null && preview?.scope === scope
  if (previewOpen && !canInsert) {
    setPreviewOpen(false)
  }
  if (!supported || !shown) {
    return null
  }
  const openPreview = (chip: QuickPromptChip) => {
    setPreview({ chip, scope })
    setPreviewOpen(true)
  }
  const namesSave = ready && chips.length === 0
  const lastChipLabel = namesSave
    ? t('components.native-chat.quickPrompts.savePrompt', 'Save prompt')
    : t('components.native-chat.quickPrompts.openQuickCommands', 'Open Quick Commands')
  const editing = preview ? commands.find((command) => command.id === preview.chip.id) : undefined
  return (
    <View ref={keepsFocus} testID="native-chat-quick-prompts">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.row}
      >
        {chips.map((chip) => {
          const previewLabel = t(
            'components.native-chat.quickPrompts.preview',
            'Preview {{label}}',
            { label: chip.label }
          )
          return (
            <Pressable
              key={chip.id}
              accessibilityRole="button"
              accessibilityLabel={t(
                'components.native-chat.quickPrompts.insert',
                'Insert {{label}}',
                { label: chip.label }
              )}
              accessibilityActions={[{ name: 'longpress', label: previewLabel }]}
              onAccessibilityAction={(event) => {
                if (event.nativeEvent.actionName === 'longpress') {
                  openPreview(chip)
                }
              }}
              style={styles.target}
              onPress={() => void insert(chip.prompt)}
              onLongPress={() => {
                ignoreLongPressReleaseClick()
                openPreview(chip)
              }}
              delayLongPress={400}
            >
              {({ pressed }) => (
                <View style={[styles.chip, pressed && controlStyles.pressed]}>
                  <Text style={styles.label} numberOfLines={1}>
                    {chip.label}
                  </Text>
                </View>
              )}
            </Pressable>
          )
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={lastChipLabel}
          style={styles.target}
          onPress={() =>
            onOpenQuickCommands(
              namesSave
                ? {
                    kind: 'new-agent-prompt',
                    agent: supportsTerminalAgentQuickCommand(agent) ? agent : null
                  }
                : { kind: 'list' }
            )
          }
          testID="native-chat-quick-prompts-add"
        >
          {({ pressed }) => (
            <View
              style={[
                styles.chip,
                namesSave ? styles.namedAdd : styles.iconAdd,
                pressed && controlStyles.pressed
              ]}
            >
              <Plus size={16} color={colors.textPrimary} strokeWidth={2} />
              {namesSave ? <Text style={styles.label}>{lastChipLabel}</Text> : null}
            </View>
          )}
        </Pressable>
      </ScrollView>
      <ActionSheetModal
        visible={previewOpen}
        centeredTitle
        title={preview?.chip.label}
        actions={[
          {
            id: 'insert',
            label: t('components.native-chat.quickPrompts.insertAction', 'Insert'),
            icon: TextCursorInput,
            onPress: () => {
              if (preview && canInsert) {
                void insert(preview.chip.prompt)
              }
            }
          },
          {
            id: 'edit',
            label: t('components.native-chat.quickPrompts.editAction', 'Edit'),
            icon: Pencil,
            disabled: !editing,
            closeBeforePress: true,
            onPress: () => {
              if (editing) {
                onOpenQuickCommands({ kind: 'edit', command: editing })
              }
            }
          }
        ]}
        onClose={() => setPreviewOpen(false)}
      >
        <View style={styles.promptBox}>
          <Text style={styles.promptText} selectable>
            {preview?.chip.prompt}
          </Text>
        </View>
      </ActionSheetModal>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  // The whole 44 pt box takes the press: react-native-web ignores hitSlop.
  target: {
    height: COMPOSER_CONTROL_SIZE + 2 * COMPOSER_CONTROL_HIT_SLOP,
    justifyContent: 'center'
  },
  chip: {
    height: COMPOSER_CONTROL_SIZE,
    maxWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    flexShrink: 0
  },
  iconAdd: {
    width: COMPOSER_CONTROL_SIZE,
    justifyContent: 'center',
    paddingHorizontal: 0
  },
  namedAdd: {
    paddingLeft: spacing.sm
  },
  label: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '500'
  },
  promptBox: {
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    padding: spacing.md
  },
  promptText: {
    ...type.body,
    color: colors.textPrimary
  }
}))
