import { useCallback } from 'react'
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router'
import { OpenAccountComputer } from '../src/account/screens/OpenAccountComputer'

/** A computer of the account that this phone can't get into yet. */
export default function OpenComputerScreen() {
  const router = useRouter()
  const { key, renew } = useLocalSearchParams<{ key?: string; renew?: string }>()
  const onOpened = useCallback((hostId: string) => router.replace(`/h/${hostId}`), [router])
  return key ? (
    <OpenAccountComputer publicKey={key} renew={renew === '1'} onOpened={onOpened} />
  ) : (
    <Redirect href="/" />
  )
}
