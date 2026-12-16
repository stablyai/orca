import {
  CookieRestoreFailure,
  cookieRestoreFailureCode,
  type BrowserCookieRestoreCode
} from '../../../../shared/browser/cookies/browser-route-cookie-recovery'
import type { DerivedBrowserRoutePartition } from '../partitions/browser-route-identity'

export class BrowserRouteCookieRestoreError extends Error {
  constructor(
    readonly code: BrowserCookieRestoreCode,
    readonly binding: DerivedBrowserRoutePartition,
    readonly recoveryId?: string
  ) {
    super(code)
  }
}

export function withRouteCookieBinding(binding: DerivedBrowserRoutePartition) {
  return (error: unknown): never => {
    const code = cookieRestoreFailureCode(error)
    const recoveryId = error instanceof CookieRestoreFailure ? error.recoveryId : undefined
    throw code ? new BrowserRouteCookieRestoreError(code, binding, recoveryId) : error
  }
}
