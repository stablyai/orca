import { requireOptionalNativeModule } from 'expo-modules-core'

/** One crash outside JS, as native code saved it. */
export type NativeCrashEntry = {
  /** `java`: an uncaught Kotlin/Java exception. `native`: a signal in native code. `anr`: Android ended an app that stopped responding. */
  kind: 'java' | 'native' | 'anr'
  name?: string
  message?: string
  /** Frames only. Java frames may be R8 names; iOS frames are a binary and an offset. */
  stack?: string
  thread?: string
  /** The build that crashed, when the platform recorded it. */
  appVersion?: string
  appBuild?: string
  /** iOS: the period, in ms since 1970, that the diagnostic covers. */
  from?: number
  to?: number
  /** Android: when it happened, in ms since 1970. */
  at?: number
  /** Android marks JS errors true. iOS marks known native exceptions false. Omitted if unknown. */
  jsError?: boolean
  /** Hand this to `acknowledgeNativeCrashes` once the entry's report is saved. */
  ack?: string
}

export type OrcaCrashCaptureModule = {
  /** Crashes not yet acknowledged, oldest first, as a JSON array of NativeCrashEntry. */
  pendingNativeCrashes(): string
  /** Forgets the entry with this `ack` and every entry listed before it. */
  acknowledgeNativeCrashes(ack: string): void
  /** Throws on the main thread, outside JS: for the crash test only. */
  crashForTest(): void
}

/** Null in a binary built before the module existed. */
export const OrcaCrashCapture =
  requireOptionalNativeModule<OrcaCrashCaptureModule>('OrcaCrashCapture')
