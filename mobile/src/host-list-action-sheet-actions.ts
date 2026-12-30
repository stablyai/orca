import { Activity, Edit3 } from 'lucide-react-native'
import type { ActionSheetAction } from './components/sheets/ActionSheetModal'
import type { Translate } from './i18n/mobile-i18n'

// Shared with the host screen's ⋯ menu; each runs once the sheet or menu it sits in has closed.
export function hostDiagnosticsAction(onPress: () => void, t: Translate): ActionSheetAction {
  return {
    id: 'networkDiagnostics',
    label: t('hostScreen.hostListActionSheetActions.networkDiagnostics', 'Network diagnostics'),
    icon: Activity,
    closeBeforePress: true,
    onPress
  }
}

export function hostEditAction(onPress: () => void, t: Translate): ActionSheetAction {
  return {
    id: 'editHost',
    label: t('hostScreen.hostListActionSheetActions.editComputer', 'Edit computer'),
    icon: Edit3,
    closeBeforePress: true,
    onPress
  }
}
