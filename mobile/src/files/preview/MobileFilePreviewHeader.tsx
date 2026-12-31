import { Keyboard } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, KeyboardOff, Pencil, Check } from 'lucide-react-native'
import { useJustUncovered, usePressOnce } from '../../components/bottom-drawer/second-tap-guard'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { useThemedStyles } from '../../theme/themed-styles'
import type { selectOpenedSessionFileTab } from '../../source-control/review/diff-state/select-opened-session-file-tab'
import {
  MobilePreviewSourceTabs,
  previewSourceSwitchLabels,
  type MobilePreviewMode
} from './documents/MobilePreviewSourceTabs'
import { MobileFilePreviewMoreButton } from './MobileFilePreviewMoreButton'
import { MobileFilePreviewShareStatus } from './MobileFilePreviewShareStatus'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import type { MobileFilePreviewRouteParams } from './mobile-file-preview-route'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import type { MobileFilePreviewShare } from './use-mobile-file-preview-share'

type Props = {
  title: string
  subtitle?: string
  params: MobileFilePreviewRouteParams | null
  client: (MobileFilePreviewRpcSender & Parameters<typeof selectOpenedSessionFileTab>[0]) | null
  source: MobileFilePreviewSource | null
  displayPath: string
  preview: MobileFilePreviewResult
  share: MobileFilePreviewShare | null
  editing: boolean
  canEdit: boolean
  isArtifact: boolean
  canSave: boolean
  saving: boolean
  hasConflict: boolean
  draftContent: string
  hasUnsavedDraft: boolean
  previewMode: MobilePreviewMode
  onPreviewModeChange: (mode: MobilePreviewMode) => void
  onBack: () => void
  onEdit: () => void
  onSave: () => void
  showToast: (message: string) => void
}

export function MobileFilePreviewHeader({
  title,
  subtitle,
  params,
  client,
  source,
  displayPath,
  preview,
  share,
  editing,
  canEdit,
  isArtifact,
  canSave,
  saving,
  hasConflict,
  draftContent,
  hasUnsavedDraft,
  previewMode,
  onPreviewModeChange,
  onBack,
  onEdit,
  onSave,
  showToast
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const previewSwitch = previewSourceSwitchLabels(preview, editing, t, displayPath)
  const typing = useJustUncovered(useKeyboardOcclusion() > 0 && editing)
  const once = usePressOnce(editing ? 'save' : 'edit')

  return (
    <>
      <SafeAreaView style={styles.header} edges={['top']}>
        <NavBar
          leading={
            <NavBarButton
              icon={ChevronLeft}
              onPress={onBack}
              accessibilityLabel={t('files.filePreviewScreen.backToFiles', 'Back to files')}
            />
          }
          title={title || t('files.filePreviewScreen.title', 'Preview')}
          fileTitle
          subtitle={subtitle}
          trailing={
            <>
              {editing ? (
                <NavBarButton
                  icon={Check}
                  prominent
                  onPress={once(onSave)}
                  disabled={!canSave || saving || hasConflict}
                  accessibilityLabel={
                    isArtifact
                      ? t('files.filePreviewScreen.saveArtifact', 'Save terminal artifact')
                      : t('files.filePreviewScreen.saveFile', 'Save file')
                  }
                />
              ) : canEdit ? (
                <NavBarButton
                  icon={Pencil}
                  onPress={once(onEdit)}
                  accessibilityLabel={t('files.filePreviewScreen.editFile', 'Edit file')}
                />
              ) : null}
              {/* In the text a drag scrolls and selects, so the keyboard needs its own way out. */}
              {typing ? (
                <NavBarButton
                  icon={KeyboardOff}
                  onPress={() => Keyboard.dismiss()}
                  accessibilityLabel={t('browser.pageKeys.hideKeyboard', 'Hide keyboard')}
                />
              ) : params ? (
                <MobileFilePreviewMoreButton
                  params={params}
                  client={client}
                  source={source}
                  path={displayPath}
                  share={share}
                  preview={preview}
                  draft={editing ? draftContent : null}
                  unsaved={hasUnsavedDraft}
                  showToast={showToast}
                />
              ) : null}
            </>
          }
          accessory={
            previewSwitch ? (
              <MobilePreviewSourceTabs
                mode={previewMode}
                onModeChange={onPreviewModeChange}
                {...previewSwitch}
              />
            ) : null
          }
        />
      </SafeAreaView>
      {share ? <MobileFilePreviewShareStatus {...share} /> : null}
    </>
  )
}
