import { credentialFileHasContent } from '../../credentials/integration-credential-file'
import {
  hasCrossProcessAntigravityCredentialSwitch,
  waitForAntigravityCredentialSwitchSettlement
} from './native-file-credential-switch-wait'
import { reconcileAbandonedAntigravityCredentialSwitch } from './native-file-credentials'

/** Whether agy's token file holds a login, after restoring one an interrupted switch displaced. */
export async function settledAntigravityTokenFilePresence(
  tokenPath: string,
  signal?: AbortSignal
): Promise<'present' | 'absent' | 'locked'> {
  if (await credentialFileHasContent(tokenPath)) {
    return 'present'
  }
  if (process.platform === 'win32') {
    return 'absent'
  }
  const settlement = await waitForAntigravityCredentialSwitchSettlement(tokenPath, signal)
  if (settlement === 'pending') {
    const recovery = await reconcileAbandonedAntigravityCredentialSwitch(tokenPath)
    if (recovery.status !== 'reconciled' || signal?.aborted) {
      return 'locked'
    }
  } else if (settlement !== 'settled') {
    return 'locked'
  }
  if (await credentialFileHasContent(tokenPath)) {
    return 'present'
  }
  return (await hasCrossProcessAntigravityCredentialSwitch(tokenPath, signal)) ? 'locked' : 'absent'
}
