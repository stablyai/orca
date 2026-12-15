import {
  DESKTOP_SCRIPT_PROVIDER_PATH_ENV,
  desktopScriptPlatform,
  packagedDesktopScriptProviderPath
} from '../desktop-script/desktop-script-provider-layout'

export function packagedProviderPathEnv(
  resourcesPath: string,
  platform: NodeJS.Platform
): Record<string, string> {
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
