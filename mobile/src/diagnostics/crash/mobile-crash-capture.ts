import Constants from 'expo-constants'
import { File, Paths } from 'expo-file-system'
import { Platform } from 'react-native'
import { OrcaCrashCapture } from '../../../modules/orca-crash-capture/src'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { postMobileFeedback, type MobileFeedbackPostResult } from '../mobile-feedback-post'
import { crashMessageLine, crashRouteLabel } from './crash-message-line'
import { normalizeCrashStack } from './crash-stack-frames'
import {
  formatMobileCrashReportText,
  type MobileCrashEnvironment,
  type MobileCrashReport
} from './mobile-crash-report'
import { createMobileCrashStore, isRecord } from './mobile-crash-store'

function environment(): MobileCrashEnvironment {
  const platform = Platform.OS === 'ios' ? 'ios' : 'android'
  const constants: object = Platform.constants ?? {}
  const build =
    platform === 'ios'
      ? Constants.expoConfig?.ios?.buildNumber
      : Constants.expoConfig?.android?.versionCode
  return {
    appVersion: Constants.expoConfig?.version ?? 'unknown',
    appBuild: String(build ?? 'unknown'),
    platform,
    osRelease: String(Platform.Version ?? 'unknown'),
    // The model, never the name its owner gave the phone.
    device:
      platform === 'android' && 'Model' in constants && typeof constants.Model === 'string'
        ? constants.Model
        : 'interfaceIdiom' in constants && constants.interfaceIdiom === 'pad'
          ? 'iPad'
          : platform === 'ios'
            ? 'iPhone'
            : 'unknown'
  }
}

const reportsFile = (): File => new File(Paths.document, 'crash-reports.json')

export const mobileCrashStore = createMobileCrashStore({
  file: {
    read: () => {
      const file = reportsFile()
      return file.exists ? file.textSync() : null
    },
    write: (text) => {
      const file = reportsFile()
      file.create({ intermediates: true, overwrite: true })
      file.writeSync(text)
    }
  },
  environment,
  newId: randomV4Uuid
})

/** What a thrown value says about itself; getters on it may throw. */
export function crashErrorDetails(error: unknown): Record<string, unknown> {
  try {
    if (error instanceof Error) {
      return {
        error_name: error.name,
        error_message: crashMessageLine(error.message),
        error_stack: normalizeCrashStack(error.stack)
      }
    }
    return { error_name: typeof error, error_message: crashMessageLine(String(error)) }
  } catch {
    return { error_name: 'unreadable' }
  }
}

/** A screen's error boundary caught it; the app is still running. */
export function recordNativeScreenCrash(error: unknown, route: string): void {
  try {
    mobileCrashStore.record({
      source: 'mobile-app',
      processType: 'react-render',
      reason: 'react-error-boundary',
      details: { ...crashErrorDetails(error), route: crashRouteLabel(route) }
    })
  } catch (failure) {
    console.warn('[crash-report] could not record a screen crash', failure)
  }
}

/** A page a desktop served failed to render; the shell is still running. */
export function recordPageCrash(
  error: { category: string; message: string },
  stacks: { stack?: string; componentStack?: string },
  page: { route: string; pageBuildId?: string; desktopVersion?: string | undefined }
): void {
  try {
    mobileCrashStore.record({
      source: 'mobile-page',
      processType: 'webview-page',
      reason: 'page-fault',
      ...(page.desktopVersion ? { desktopVersion: page.desktopVersion } : {}),
      ...(page.pageBuildId ? { pageBuildId: page.pageBuildId } : {}),
      details: {
        error_name: error.category,
        error_message: crashMessageLine(error.message),
        // Normalized again here: the page is the desktop's code, and this is the app's own boundary.
        error_stack: normalizeCrashStack(stacks.stack) || undefined,
        component_stack: normalizeCrashStack(stacks.componentStack) || undefined,
        route: crashRouteLabel(page.route)
      }
    })
  } catch (failure) {
    console.warn('[crash-report] could not record a page crash', failure)
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Saves what native code recorded about crashes outside JS; once, at launch. */
export function importNativeCrashes(): void {
  try {
    const entries: unknown = JSON.parse(OrcaCrashCapture?.takeNativeCrashes() ?? '[]')
    if (!Array.isArray(entries)) {
      return
    }
    for (const entry of entries.slice(0, 5).filter(isRecord)) {
      // iOS reports the abort (signal 6) that ends a fatal JS error; the JS report already has its frames.
      if (
        Platform.OS === 'ios' &&
        /\bsignal 6\b/.test(text(entry.name) ?? '') &&
        mobileCrashStore.takeNativeEcho()
      ) {
        continue
      }
      mobileCrashStore.record({
        source: 'mobile-native',
        processType: Platform.OS,
        reason: entry.kind === 'anr' ? 'not-responding' : 'native-crash',
        details: {
          error_name: text(entry.name) ?? 'unknown',
          error_message: crashMessageLine(entry.message, text(entry.name)),
          native_stack: text(entry.stack),
          thread: text(entry.thread)
        }
      })
    }
  } catch (failure) {
    console.warn('[crash-report] could not read native crashes', failure)
  }
}

/** Saves a fatal JS error before React Native's own handler ends the process. */
export function installFatalJsCrashCapture(): void {
  const previous = ErrorUtils.getGlobalHandler()
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    // A development build shows the error over the app and keeps running.
    if (isFatal && !__DEV__) {
      try {
        mobileCrashStore.record({
          source: 'mobile-app',
          processType: 'hermes',
          reason: 'fatal-js-error',
          details: crashErrorDetails(error)
        })
      } catch {
        // Nothing may stand between a fatal error and the handler that reports it.
      }
    }
    previous(error, isFatal)
  })
}

export async function submitMobileCrashReport(
  report: MobileCrashReport,
  notes: string
): Promise<MobileFeedbackPostResult> {
  return postMobileFeedback({
    feedback: formatMobileCrashReportText(report, notes),
    submissionType: 'crash',
    appVersion: report.appVersion,
    platform: report.platform,
    osRelease: report.osRelease,
    arch: report.device
  })
}
