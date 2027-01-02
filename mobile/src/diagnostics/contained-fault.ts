import { captureBridgeError } from '../mobile-web-shell/bridge/protocol/bridge-error-capture'

type ContainedFaultReporter = (error: unknown, componentStack?: string | null) => void

let report: ContainedFaultReporter = () => {}
const reported = new Set<string>()

/** The page tells its shell; the app's own screens write the app's log. */
export function publishContainedFaultReporter(reporter: ContainedFaultReporter): void {
  report = reporter
}

/** Once per message: one bug can fail every row of a list, and each again as it scrolls back. */
export function reportContainedFault(error: unknown, componentStack?: string | null): void {
  const { message } = captureBridgeError(error)
  if (!reported.has(message)) {
    reported.add(message)
    report(error, componentStack)
  }
}
