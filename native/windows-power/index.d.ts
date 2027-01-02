/** The system keeps running instead of idling to sleep; also honoured with no display session. */
export declare const POWER_REQUEST_SYSTEM: 1
/** The display stays on. Windows ignores it for a disconnected session. */
export declare const POWER_REQUEST_DISPLAY: 2
/** This process keeps running; holds the system awake only on Traditional Sleep (S3) machines. */
export declare const POWER_REQUEST_EXECUTION: 4

/** A held power request; opaque. Windows drops it when the process exits. */
export type PowerRequest = { readonly __brand: 'OrcaPowerRequest' }

/** Holds the POWER_REQUEST_* bits in `types`; `powercfg /requests` shows `reason`. Throws naming the failed Win32 call. */
export declare function acquirePowerRequest(reason: string, types: number): PowerRequest

/** Releases a held request; releasing one twice does nothing. */
export declare function releasePowerRequest(request: PowerRequest): void

/** Whether this machine sleeps through Modern Standby (S0 low power idle); null if unreadable. */
export declare function isModernStandbyCapable(): boolean | null

export type PowerThrottlingOptOutResult = {
  /** True when SetProcessInformation accepted the execution-speed EcoQoS opt-out. */
  throttlingDisabled: boolean
  /** True when an inherited IDLE_PRIORITY_CLASS was raised to NORMAL_PRIORITY_CLASS. */
  priorityRaised: boolean
}

/** Opts this process out of Windows EcoQoS and raises an inherited idle priority class; never throws for unsupported builds. */
export declare function optOutOfPowerThrottling(): PowerThrottlingOptOutResult

/** Same opt-out for another process; an exited or inaccessible process yields both flags false. */
export declare function optOutOfPowerThrottlingForProcess(pid: number): PowerThrottlingOptOutResult

/** Whether the resolved native .node binding exports `name` directly (not only a JS wrapper). */
export declare function hasNativeExport(name: string): boolean
