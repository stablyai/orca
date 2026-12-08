import { AsyncLocalStorage } from 'node:async_hooks'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'

type CheckoutScope = { realRoot: string; active: boolean }

// A project-scoped write's checkout. Admission proved its path symlink-free, but a symlink swapped in
// by another local process before the write resolves could still point into another project Orca
// allows; inside this scope every path the write authorizes must resolve inside the checkout itself.
const checkoutScope = new AsyncLocalStorage<CheckoutScope>()

/** Runs `act` held to `realRoot`. Ends with the act, so timers it leaves behind are never held to it. */
export async function runConfinedToCheckout<T>(
  realRoot: string,
  act: () => Promise<T>
): Promise<T> {
  const scope: CheckoutScope = { realRoot, active: true }
  try {
    return await checkoutScope.run(scope, act)
  } finally {
    scope.active = false
  }
}

/** False when a confined act authorizes a real path outside its checkout. Both are realpaths, so
 *  containment is exact. */
export function isWithinConfinedCheckout(realPath: string): boolean {
  const scope = checkoutScope.getStore()
  return !scope?.active || isDescendantOrEqualExact(realPath, scope.realRoot)
}
