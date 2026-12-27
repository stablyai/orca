import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  antigravityAgyOrcaHomeRevision,
  onAntigravityChatAuthChanged
} from '../chat/antigravity-chat-auth-method'
import {
  agyDirectSharedServerRevision,
  agyVerifiedDirectLoginGrantId,
  agyDirectLoginRevision
} from '../login/agy-direct-login-revision'

let authRevision = 0
onAntigravityChatAuthChanged(() => authRevision++)

let switching = 0
let uncertainWrites = 0

// Native credentials can change before the vault has published the selection.
export async function duringAccountSelection<T>(
  select: () => Promise<T>,
  wrote?: () => boolean
): Promise<T> {
  switching++
  try {
    return await select()
  } catch (error) {
    if (wrote?.()) {
      uncertainWrites++
    }
    throw error
  } finally {
    switching--
  }
}

export type RestartAccountSnapshot = ((
  account: string | undefined,
  apiKey?: boolean
) => boolean) & {
  unchanged: () => boolean
}

export function captureRestartAccount(): RestartAccountSnapshot {
  const auth = authRevision
  const key = antigravityAgyOrcaHomeRevision()
  const selected = AGY_HOST_SELECTION.current()
  const choice = AGY_HOST_SELECTION.choiceRevision
  const writes = uncertainWrites
  const direct = agyDirectSharedServerRevision()
  const firstRead = agyVerifiedDirectLoginGrantId() === undefined
  const login = agyDirectLoginRevision()
  const hostCurrent = () =>
    switching === 0 && writes === uncertainWrites && choice === AGY_HOST_SELECTION.choiceRevision
  const directCurrent = () =>
    direct === agyDirectSharedServerRevision() ||
    (firstRead &&
      agyVerifiedDirectLoginGrantId() === null &&
      login === agyDirectLoginRevision() &&
      direct + 1 === agyDirectSharedServerRevision())
  const check = (account: string | undefined, apiKey = false) => {
    if (auth !== authRevision) {
      return false
    }
    // A launch without a host login uses another credential authority.
    if (account === undefined) {
      return !apiKey || key === antigravityAgyOrcaHomeRevision()
    }
    const admitted = selected ?? AGY_HOST_SELECTION.current()
    const matches =
      account === admitted ||
      (admitted !== null && account === AGY_HOST_SELECTION.stuckHolder(admitted))
    return hostCurrent() && account !== '?' && matches && (account !== '' || directCurrent())
  }
  return Object.assign(check, {
    unchanged: () =>
      auth === authRevision &&
      key === antigravityAgyOrcaHomeRevision() &&
      hostCurrent() &&
      directCurrent()
  })
}
