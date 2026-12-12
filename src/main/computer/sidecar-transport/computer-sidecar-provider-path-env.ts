import {
  DESKTOP_SCRIPT_PROVIDER_PATH_ENV,
  desktopScriptPlatform,
  packagedDesktopScriptProviderPath
} from '../desktop-script/desktop-script-provider-layout'
import {
  MACOS_COMPUTER_USE_APP_PATH_ENV,
  packagedMacOSComputerUseAppPath
} from '../macos-native/macos-native-provider-layout'

export function packagedProviderPathEnv(
  resourcesPath: string,
  platform: NodeJS.Platform
): Record<string, string> {
  if (platform === 'darwin') {
    return { [MACOS_COMPUTER_USE_APP_PATH_ENV]: packagedMacOSComputerUseAppPath(resourcesPath) }
  }
  const scriptPlatform = desktopScriptPlatform(platform)
  return scriptPlatform
    ? {
        [DESKTOP_SCRIPT_PROVIDER_PATH_ENV]: packagedDesktopScriptProviderPath(
          resourcesPath,
          scriptPlatform
        )
      }
    : {}
}
