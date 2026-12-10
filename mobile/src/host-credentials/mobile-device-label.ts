import Constants from 'expo-constants'
import { Platform } from 'react-native'
import {
  isGenericMobileDeviceLabel,
  isPlaceholderMobileDeviceLabel
} from '../../../src/shared/remote-runtime/pairing/mobile-device-label'

export function resolveMobileDeviceLabel(): string {
  const constantName = typeof Constants?.deviceName === 'string' ? Constants.deviceName.trim() : ''
  if (constantName && !isGenericMobileDeviceLabel(constantName)) {
    return constantName.slice(0, 64)
  }
  const constants: object | null =
    Platform?.constants && typeof Platform.constants === 'object' ? Platform.constants : null
  if (Platform?.OS === 'android') {
    const model =
      constants && 'Model' in constants && typeof constants.Model === 'string'
        ? constants.Model.trim()
        : ''
    return model && !isPlaceholderMobileDeviceLabel(model) ? model.slice(0, 64) : 'Android'
  }
  if (Platform?.OS === 'ios') {
    return constants && 'interfaceIdiom' in constants && constants.interfaceIdiom === 'pad'
      ? 'iPad'
      : 'iPhone'
  }
  return 'Orca Mobile'
}
