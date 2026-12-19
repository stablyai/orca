import { useMemo, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { X } from 'lucide-react-native'
import type { DictationTerm } from '../../../src/shared/speech/dictation/dictation-dictionary'
import { previewDictationImport } from '../../../src/shared/speech/dictation/dictation-import'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { MobilePendingButton } from '../components/controls/MobilePendingButton'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export function MobileDictationImportDrawer({
  visible,
  existing,
  onClose,
  onImport
}: {
  visible: boolean
  existing: readonly DictationTerm[]
  onClose: () => void
  onImport: (terms: DictationTerm[]) => Promise<void>
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [text, setText] = useState('')
  const [removed, setRemoved] = useState<ReadonlySet<number>>(new Set())
  const [pending, setPending] = useState(false)
  const preview = useMemo(() => previewDictationImport(text, existing), [existing, text])
  const terms = preview.terms.filter((_, index) => !removed.has(index))
  const close = () => {
    setText('')
    setRemoved(new Set())
    onClose()
  }
  const importTerms = async () => {
    setPending(true)
    try {
      await onImport(terms)
      close()
    } finally {
      setPending(false)
    }
  }
  return (
    <BottomDrawer visible={visible} onClose={close} contentScrollable>
      <SheetHeader title={t('settings.voiceSettingsScreen.importWords', 'Import word list')} />
      <View style={styles.content}>
        <Text style={styles.description}>
          {t(
            'settings.voiceSettingsScreen.importInstructions',
            'Paste words separated by lines, commas, semicolons, or tabs. Wispr Flow CSV uses one word or a misspelling and correction on each row.'
          )}
        </Text>
        <TextInput
          value={text}
          onChangeText={(value) => {
            setText(value)
            setRemoved(new Set())
          }}
          multiline
          textAlignVertical="top"
          accessibilityLabel={t('settings.voiceSettingsScreen.wordList', 'Word list')}
          placeholder={'Orca\nWispr Flow\nWhisper,Wispr'}
          style={styles.input}
        />
        <Text style={styles.summary}>
          {t(
            'settings.voiceSettingsScreen.importSummary',
            '{{count}} to add, {{duplicates}} duplicates skipped',
            {
              count: terms.length,
              duplicates: preview.duplicates
            }
          )}
        </Text>
        <ScrollView style={styles.preview} keyboardShouldPersistTaps="handled">
          {preview.terms.map((entry, index) =>
            removed.has(index) ? null : (
              <View key={`${entry.term}-${entry.heardAs ?? ''}-${index}`} style={styles.row}>
                <Text style={styles.term} numberOfLines={1}>
                  {entry.heardAs ? `${entry.heardAs} → ${entry.term}` : entry.term}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    'settings.voiceSettingsScreen.removeImportedWord',
                    'Remove {{word}}',
                    {
                      word: entry.term
                    }
                  )}
                  onPress={() => setRemoved(new Set([...removed, index]))}
                >
                  <X size={18} color={colors.textSecondary} />
                </Pressable>
              </View>
            )
          )}
        </ScrollView>
        <MobilePendingButton
          label={t('settings.voiceSettingsScreen.addImportedWords', 'Add {{count}} words', {
            count: terms.length
          })}
          disabled={terms.length === 0}
          pending={pending}
          onPress={() => void importTerms()}
          style={styles.button}
          labelStyle={styles.buttonLabel}
          spinnerColor={colors.textSecondary}
        />
      </View>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  description: { color: colors.textSecondary, fontSize: 13 },
  input: {
    minHeight: 128,
    maxHeight: 240,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    borderRadius: 10,
    padding: spacing.md,
    color: colors.textPrimary,
    backgroundColor: colors.editorSurface
  },
  summary: { color: colors.textSecondary, fontSize: 12 },
  preview: { maxHeight: 168 },
  row: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator
  },
  term: { color: colors.textPrimary, flex: 1, fontSize: 14 },
  button: {
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: colors.accentBlue
  },
  buttonLabel: { color: colors.onAccent, fontWeight: '600' }
}))
