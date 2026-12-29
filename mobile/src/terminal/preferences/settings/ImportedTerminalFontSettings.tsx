import { useCallback, useEffect, useState } from 'react'
import { Alert } from 'react-native'
import { translate, type Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { ListRow } from '../../../components/list/ListGroup'
import { PickerModal, type PickerOption } from '../../../components/sheets/PickerModal'
import { useBottomDrawerFollowUp } from '../../../components/bottom-drawer/use-bottom-drawer-follow-up'
import { SettingsSection } from '../../../settings/settings-screen-frame'
import {
  MAX_IMPORTED_TERMINAL_FONT_BYTES,
  TERMINAL_FONT_IMPORT_SUPPORTED,
  clearImportedTerminalFont,
  importTerminalFontFile
} from '../../../platform/terminal-fonts/imported-terminal-font-files'
import {
  loadImportedTerminalFontChoice,
  subscribeImportedTerminalFontChoice
} from '../../../storage/preferences'
import type { ImportedTerminalFontChoice } from '../../fonts/imported-terminal-font'

type FontFileValue = 'none' | 'imported' | 'import'

export type ImportedTerminalFontSetting = {
  choice: ImportedTerminalFontChoice | null
  clear: () => void
}

function reportImportFailure(message: string) {
  Alert.alert(translate('app.terminalSettings.fontFileFailedTitle', 'Font not imported'), message)
}

async function importFontFile() {
  try {
    const result = await importTerminalFontFile()
    if (result.status === 'unsupported') {
      reportImportFailure(
        translate(
          'app.terminalSettings.fontFileUnsupported',
          'Choose a .ttf, .otf, .woff or .woff2 font file.'
        )
      )
    } else if (result.status === 'too-large') {
      reportImportFailure(
        translate(
          'app.terminalSettings.fontFileTooLarge',
          'Choose a font file under {{megabytes}} MB, or a subset of it.',
          { megabytes: MAX_IMPORTED_TERMINAL_FONT_BYTES / 1024 / 1024 }
        )
      )
    }
  } catch {
    reportImportFailure(
      translate('app.terminalSettings.fontFileCopyFailed', 'The font file could not be copied.')
    )
  }
}

export function useImportedTerminalFontSetting(): ImportedTerminalFontSetting {
  const [choice, setChoice] = useState<ImportedTerminalFontChoice | null>(null)
  useEffect(() => {
    let stale = false
    // A save lands through the subscription, so a slower first read must not undo it.
    let saved = false
    void loadImportedTerminalFontChoice().then((loaded) => {
      if (!stale && !saved) {
        setChoice(loaded)
      }
    })
    const unsubscribe = subscribeImportedTerminalFontChoice((next) => {
      saved = true
      setChoice(next)
    })
    return () => {
      stale = true
      unsubscribe()
    }
  }, [])
  const clear = useCallback(() => {
    void clearImportedTerminalFont().catch(() => {})
  }, [])
  return { choice, clear }
}

function fontFileOptions(
  choice: ImportedTerminalFontChoice | null,
  t: Translate
): PickerOption<FontFileValue>[] {
  return [
    { value: 'none', label: t('app.terminalSettings.fontFileNone', 'None') },
    ...(choice ? [{ value: 'imported' as const, label: choice.name }] : []),
    {
      value: 'import',
      label: choice
        ? t('app.terminalSettings.fontFileImportAnother', 'Import another font file…')
        : t('app.terminalSettings.fontFileImport', 'Import font file…'),
      subtitle: t('app.terminalSettings.fontFileTypes', 'TTF, OTF, WOFF or WOFF2')
    }
  ]
}

/** The imported font file row. A page cannot pick or store a file, so only the phone app shows it. */
export function ImportedTerminalFontSection({
  setting,
  onOpenPicker
}: {
  setting: ImportedTerminalFontSetting
  onOpenPicker: () => void
}) {
  const t = useMobileTranslation()
  if (!TERMINAL_FONT_IMPORT_SUPPORTED) {
    return null
  }
  return (
    <SettingsSection
      footer={t(
        'app.terminalSettings.fontFileFooter',
        'Draws a font file from this device ahead of the font above, such as an icon font or one with Hangul or CJK glyphs. Characters it lacks use the font above.'
      )}
    >
      <ListRow
        key="fontFile"
        title={t('app.terminalSettings.fontFile', 'Font file')}
        value={setting.choice?.name ?? t('app.terminalSettings.fontFileNone', 'None')}
        picker
        onPress={onOpenPicker}
      />
    </SettingsSection>
  )
}

export function ImportedTerminalFontPicker({
  visible,
  setting,
  onClose
}: {
  visible: boolean
  setting: ImportedTerminalFontSetting
  onClose: () => void
}) {
  const t = useMobileTranslation()
  // The file picker opens once the sheet is gone: iOS shows one modal at a time.
  const followUp = useBottomDrawerFollowUp(onClose)
  if (!TERMINAL_FONT_IMPORT_SUPPORTED) {
    return null
  }
  return (
    <PickerModal<FontFileValue>
      visible={visible}
      title={t('app.terminalSettings.fontFilePickerTitle', 'Terminal font file')}
      options={fontFileOptions(setting.choice, t)}
      selected={setting.choice ? 'imported' : 'none'}
      onSelect={(value) => {
        if (value === 'none') {
          setting.clear()
        } else if (value === 'import') {
          followUp.closeThen(() => void importFontFile())
        }
      }}
      {...followUp.drawerProps}
    />
  )
}
