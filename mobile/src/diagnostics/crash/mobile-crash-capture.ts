import Constants from 'expo-constants'
import { File, Paths } from 'expo-file-system'
import { Platform } from 'react-native'
import { OrcaCrashCapture } from '../../../modules/orca-crash-capture/src'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { postMobileFeedback, type MobileFeedbackPostResult } from '../mobile-feedback-post'
import {
  crashErrorName,
  crashMessageLine,
  crashRouteLabel,
  iosTerminationReasonLine
} from './crash-message-line'
import { normalizeCrashStack } from './crash-stack-frames'
import {
  formatMobileCrashReportText,
  metricKitDetails,
  type MobileCrashEnvironment,
  type MobileCrashReportInput,
  type MobileCrashReport
} from './mobile-crash-report'
import { createMobileCrashStore, MAX_MOBILE_CRASH_REPORTS } from './mobile-crash-store'
import { isRecord } from '../../../../src/shared/validation/record'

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

// Kept in two files, each headed by a revision number. A write replaces the staler file first, so
// whichever write fails or is cut short, one whole file is left: the new revision or the one before.
// In the cache directory, which no iCloud or Android backup copies: a report leaves the phone only when sent.
const reportFiles = (): File[] =>
  ['crash-reports.json', 'crash-reports.copy.json'].map((name) => new File(Paths.cache, name))

type SavedRevision = { revision: number; text: string }

function savedRevision(file: File): SavedRevision | null {
  try {
    if (!file.exists) {
      return null
    }
    const content = file.textSync()
    const lineEnd = content.indexOf('\n')
    const revision = Number(content.slice(0, lineEnd))
    const text = content.slice(lineEnd + 1)
    return lineEnd > 0 && Number.isSafeInteger(revision) && isRecord(JSON.parse(text))
      ? { revision, text }
      : null
  } catch {
    return null
  }
}

export const mobileCrashStore = createMobileCrashStore({
  file: {
    read: () => {
      const [first, second] = reportFiles().map(savedRevision)
      return ((second?.revision ?? -1) > (first?.revision ?? -1) ? second : first)?.text ?? null
    },
    write: (text) => {
      const files = reportFiles().map((file) => ({
        file,
        revision: savedRevision(file)?.revision ?? -1
      }))
      const next = Math.max(...files.map(({ revision }) => revision)) + 1
      const [stale, fresh] = files.sort((left, right) => left.revision - right.revision)
      stale!.file.create({ intermediates: true, overwrite: true })
      stale!.file.writeSync(`${next}\n${text}`)
      try {
        fresh!.file.create({ intermediates: true, overwrite: true })
        fresh!.file.writeSync(`${next}\n${text}`)
      } catch {
        // One whole copy of the new revision is saved; the write has succeeded.
      }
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
        error_name: crashErrorName(error.name),
        // The name too: a connection error can keep its wording there and only a host in the message.
        error_message: crashMessageLine(error.message, error.name),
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

/** A page a desktop served failed to render. Saved on hold: the shell reloads the page once before it gives up. */
export function recordPageCrash(
  error: { category: string; message: string },
  stacks: { stack?: string; componentStack?: string },
  page: { route: string; pageBuildId?: string; desktopVersion?: string | undefined }
): void {
  try {
    mobileCrashStore.record(
      {
        source: 'mobile-page',
        processType: 'webview-page',
        reason: 'page-fault',
        // The desktop's word, written into a line-based report: one short line or nothing.
        ...(page.desktopVersion && /^[\w.+-]{1,64}$/.test(page.desktopVersion)
          ? { desktopVersion: page.desktopVersion }
          : {}),
        ...(page.pageBuildId && /^[\w.+-]{1,128}$/.test(page.pageBuildId)
          ? { pageBuildId: page.pageBuildId }
          : {}),
        details: {
          error_name: crashErrorName(error.category),
          error_message: crashMessageLine(error.message, error.category),
          // Normalized again here: the page is the desktop's code, and this is the app's own boundary.
          error_stack: normalizeCrashStack(stacks.stack) || undefined,
          component_stack: normalizeCrashStack(stacks.componentStack) || undefined,
          route: crashRouteLabel(page.route)
        }
      },
      { hold: true }
    )
  } catch (failure) {
    console.warn('[crash-report] could not record a page crash', failure)
  }
}

/** Ends the holds on page-fault reports: `offer` when the page just failed for good, not at launch. */
export function settleHeldPageCrashes(offer: boolean): void {
  try {
    mobileCrashStore.settleHeld(offer)
  } catch (failure) {
    console.warn('[crash-report] could not settle a page crash', failure)
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

// A version or build number as the platform reports it, not free text.
const BUILD_FIELD = /^[\w.+-]{1,32}$/

function crashedBuild(entry: Record<string, unknown>): MobileCrashReportInput['crashedBuild'] {
  const { appVersion, appBuild } = entry
  return typeof appVersion === 'string' &&
    typeof appBuild === 'string' &&
    BUILD_FIELD.test(appVersion) &&
    BUILD_FIELD.test(appBuild)
    ? { appVersion, appBuild }
    : undefined
}

// iOS reports the abort that ends a fatal JS error in a diagnostic whose period ends after the error:
// a day's reporting period at most, or the moment of the next launch.
const IOS_ECHO_LEAD_MS = 24 * 60 * 60 * 1000
const IOS_ECHO_LAG_MS = 5 * 60 * 1000
// Android's Java handler runs right after the JS one, in the same dying process.
const JAVA_ECHO_LEAD_MS = 10 * 1000
const JAVA_ECHO_LAG_MS = 5 * 1000

// The native record of a fatal JS error whose report the JS handler already saved, with JS frames.
function isSavedJsFatal(entry: Record<string, unknown>, build: string | undefined): boolean {
  if (entry.jsError === true && typeof entry.at === 'number') {
    return mobileCrashStore.takeNativeEcho({
      from: entry.at - JAVA_ECHO_LEAD_MS,
      to: entry.at + JAVA_ECHO_LAG_MS,
      ...(build ? { build } : {})
    })
  }
  // On iOS the fatal ends in an abort (signal 6) that MetricKit reports for a period, not a moment.
  return (
    Platform.OS === 'ios' &&
    entry.jsError !== false &&
    /\bsignal 6\b/.test(text(entry.name) ?? '') &&
    typeof entry.from === 'number' &&
    typeof entry.to === 'number' &&
    mobileCrashStore.takeNativeEcho({
      from: entry.from - IOS_ECHO_LEAD_MS,
      to: entry.to + IOS_ECHO_LAG_MS,
      // The build number alone: MetricKit's version string is not known to match the app's own.
      ...(build ? { build: build.slice(build.indexOf(' ') + 1) } : {})
    })
  )
}

function nativeCrashMessage(entry: Record<string, unknown>): string | undefined {
  if (Platform.OS === 'ios') {
    return iosTerminationReasonLine(entry.message, text(entry.name))
  }
  // Android's ANR description names the app component and can resemble a network location.
  if (entry.kind === 'anr') {
    return text(entry.message)?.split(/\r?\n/, 1)[0]
  }
  return crashMessageLine(entry.message, text(entry.name))
}

/**
 * Saves what native code recorded about crashes outside JS; at launch, and on iOS whenever the app
 * comes forward. An entry is acknowledged only once its report is saved, so a failed save or a full
 * store leaves it with native code for the next time.
 */
export function importNativeCrashes(): void {
  try {
    const entries: unknown = JSON.parse(OrcaCrashCapture?.pendingNativeCrashes() ?? '[]')
    if (!Array.isArray(entries)) {
      return
    }
    for (const entry of entries.filter(isRecord)) {
      const ack = text(entry.ack)
      if (!ack) {
        continue
      }
      const build = crashedBuild(entry)
      if (!isSavedJsFatal(entry, build && `${build.appVersion} ${build.appBuild}`)) {
        // A backlog must not push out reports the user has yet to answer.
        if (mobileCrashStore.pending().length >= MAX_MOBILE_CRASH_REPORTS) {
          return
        }
        mobileCrashStore.record({
          source: 'mobile-native',
          processType: Platform.OS,
          reason: entry.kind === 'anr' ? 'not-responding' : 'native-crash',
          ...(build ? { crashedBuild: build } : {}),
          details: {
            error_name: text(entry.name) ?? 'unknown',
            error_message: nativeCrashMessage(entry),
            native_stack: text(entry.stack),
            thread: text(entry.thread),
            ...(Platform.OS === 'ios' ? metricKitDetails(entry) : {})
          }
        })
      }
      OrcaCrashCapture?.acknowledgeNativeCrashes(ack)
    }
  } catch (failure) {
    console.warn('[crash-report] could not read native crashes', failure)
  }
}

/** Saves a fatal JS error before React Native's own handler ends the process. */
function installFatalJsCrashCapture(): void {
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

// On import: the app entry imports this before the router, whose own modules can throw while loading.
installFatalJsCrashCapture()
