import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  agyDirectSharedServerRevision,
  agyVerifiedDirectLoginGrantId,
  agyDirectLoginRevision
} from './agy-direct-login-revision'

let authRevision = 0
let keyRevision = 0
export const antigravityAgyOrcaHomeRevision = () => keyRevision

export function noteRestartAuthChange(kind: 'method' | 'key') {
  if (kind === 'method') {
    authRevision++
  } else {
    keyRevision++
  }
}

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

export function captureRestartAccount() {
  const auth = authRevision
  const key = keyRevision
  const selected = AGY_HOST_SELECTION.current()
  const choice = AGY_HOST_SELECTION.choiceRevision
  const writes = uncertainWrites
  const direct = agyDirectSharedServerRevision()
  const firstRead = agyVerifiedDirectLoginGrantId() === undefined
  const login = agyDirectLoginRevision()
  return (account: string | undefined, apiKey = false) => {
    if (auth !== authRevision) {
      return false
    }
    // A launch without a host login uses another credential authority.
    if (account === undefined) {
      return !apiKey || key === keyRevision
    }
    return (
      switching === 0 &&
      writes === uncertainWrites &&
      choice === AGY_HOST_SELECTION.choiceRevision &&
      account !== '?' &&
      (selected ?? AGY_HOST_SELECTION.current()) === account &&
      (account !== '' ||
        direct === agyDirectSharedServerRevision() ||
        (firstRead &&
          agyVerifiedDirectLoginGrantId() === null &&
          login === agyDirectLoginRevision() &&
          direct + 1 === agyDirectSharedServerRevision()))
    )
  }
}
