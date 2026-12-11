import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application'
import Constants, { ExecutionEnvironment } from 'expo-constants'
import { Platform } from 'react-native'

// Store clients use the project config; installed releases must identify the native binary.
const useAppConfig = Constants.executionEnvironment === ExecutionEnvironment.StoreClient

export const installedAppVersion =
  (useAppConfig ? null : nativeApplicationVersion) ?? Constants.expoConfig?.version ?? null

export const installedAppBuildVersion =
  (useAppConfig ? null : nativeBuildVersion) ??
  (Platform.OS === 'ios'
    ? Constants.expoConfig?.ios?.buildNumber
    : Constants.expoConfig?.android?.versionCode?.toString()) ??
  null
