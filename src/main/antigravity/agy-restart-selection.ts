import { AGY_HOST_SELECTION } from './agy-account-selection'
import { agyDirectSharedServerRevision } from './agy-direct-login-revision'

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

// Native credentials can change before the vault has published the selection.
export async function duringAccountSelection<T>(select: () => Promise<T>): Promise<T> {
  switching++
  try {
    return await select()
  } finally {
    switching--
  }
}

export function captureRestartAccount() {
  const auth = authRevision
  const key = keyRevision
  const selected = AGY_HOST_SELECTION.current()
  const choice = AGY_HOST_SELECTION.choiceRevision
  const direct = agyDirectSharedServerRevision()
  return (account: string | undefined) => {
    if (auth !== authRevision) {
      return false
    }
    // A launch without a host login uses another credential authority.
    if (account === undefined) {
      return key === keyRevision
    }
    return (
      switching === 0 &&
      choice === AGY_HOST_SELECTION.choiceRevision &&
      (selected === null || selected === account) &&
      (account !== '' || direct === agyDirectSharedServerRevision())
    )
  }
}
