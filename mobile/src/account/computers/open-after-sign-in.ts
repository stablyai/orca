import { loadHostCatalog } from '../../host-catalog/host-store'
import { phoneAccount } from '../phone-account'
import { computersServiceUrl } from '../sign-in-service-url'
import { phoneComputers } from './phone-computers'

const WAIT_MS = 5 * 60_000
let newest = 0

/**
 * Whether to open now what a person tapped outside the app. On a phone without a computer that waits
 * until they have signed in and the phone has tried to connect. False once it took too long, something
 * newer was tapped, or another account took over.
 */
export async function opensAfterSignIn(): Promise<boolean> {
  newest += 1
  const own = newest
  let signedInAs = phoneAccount.signInKey()
  const stored = computersServiceUrl ? await loadHostCatalog().catch(() => null) : null
  if (!stored || stored.length > 0) {
    return true
  }
  return new Promise((resolve) => {
    const end = (opens: boolean) => {
      clearTimeout(timer)
      stops.forEach((stop) => stop())
      resolve(opens)
    }
    const check = () => {
      const key = phoneAccount.signInKey()
      if (own !== newest || (signedInAs && key !== signedInAs)) {
        end(false)
      } else if (phoneAccount.getState() === 'off') {
        end(true)
      } else if (key) {
        signedInAs = key
        const { connecting, list, problem } = phoneComputers.getState()
        if (!connecting && (list || problem)) {
          end(true)
        }
      }
    }
    const timer = setTimeout(() => end(false), WAIT_MS)
    const stops = [phoneAccount.subscribe(check), phoneComputers.subscribe(check)]
    check()
  })
}
