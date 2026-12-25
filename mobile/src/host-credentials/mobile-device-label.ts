import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { sliceAtCodeUnitLimit } from '../../../src/shared/text/surrogate-safe-text-slice'
import {
  isGenericMobileDeviceLabel,
  isPlaceholderMobileDeviceLabel
} from '../../../src/shared/remote-runtime/pairing/mobile-device-label'

export function resolveMobileDeviceLabel(): string {
  const constantName = typeof Constants?.deviceName === 'string' ? Constants.deviceName.trim() : ''
  if (constantName && !isGenericMobileDeviceLabel(constantName)) {
    return sliceAtCodeUnitLimit(constantName, 64)
  }
  const constants: object | null =
    Platform?.constants && typeof Platform.constants === 'object' ? Platform.constants : null
  if (Platform?.OS === 'android') {
    const model =
      constants && 'Model' in constants && typeof constants.Model === 'string'
        ? constants.Model.trim()
        : ''
    return model && !isPlaceholderMobileDeviceLabel(model)
      ? sliceAtCodeUnitLimit(model, 64)
      : 'Android'
  }
  if (Platform?.OS === 'ios') {
    return constants && 'interfaceIdiom' in constants && constants.interfaceIdiom === 'pad'
      ? 'iPad'
      : 'iPhone'
  }
  return 'Orca Mobile'
}
