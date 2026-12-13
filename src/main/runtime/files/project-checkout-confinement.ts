import { AsyncLocalStorage } from 'node:async_hooks'
import { relative, sep } from 'node:path'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'

type CheckoutScope = {
  realRoot: string
  active: boolean
  refusesName: (segment: string) => boolean
}

// A project-scoped write's checkout. Admission proved its path symlink-free, but a symlink swapped in
// by another local process before the write resolves could still point into another project Orca
// allows, or into a name the write may not touch; inside this scope every path the write authorizes
// must resolve inside the checkout itself and name nothing `refusesName` refuses.
const checkoutScope = new AsyncLocalStorage<CheckoutScope>()

/** Runs `act` held to `realRoot`. Ends with the act, so timers it leaves behind are never held to it. */
export async function runConfinedToCheckout<T>(
  realRoot: string,
  act: () => Promise<T>,
  refusesName: (segment: string) => boolean = () => false
): Promise<T> {
  const scope: CheckoutScope = { realRoot, active: true, refusesName }
  try {
    return await checkoutScope.run(scope, act)
  } finally {
    scope.active = false
  }
}

/** False when a confined act authorizes a real path outside its checkout, or one whose components
 *  below it are refused. Both are realpaths, so containment is exact. */
export function isWithinConfinedCheckout(realPath: string): boolean {
  const scope = checkoutScope.getStore()
  if (!scope?.active) {
    return true
  }
  if (!isDescendantOrEqualExact(realPath, scope.realRoot)) {
    return false
  }
  const within = relative(scope.realRoot, realPath)
  return within === '' || !within.split(sep).some(scope.refusesName)
}
