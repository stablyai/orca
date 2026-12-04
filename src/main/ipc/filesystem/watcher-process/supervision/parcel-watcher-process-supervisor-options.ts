export type WatcherProcessSupervisorOptions = {
  entryPath?: string
  useInProcessVitestFallback?: boolean
  disableIdleDeliveryCanary?: boolean
  /** OS event delivery for this supervisor's child stalled (true) or recovered (false). */
  onDeliveryStallChange?: (stalled: boolean) => void
}
