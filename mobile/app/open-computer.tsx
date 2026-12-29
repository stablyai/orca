import { useCallback } from 'react'
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router'
import { OpenAccountComputer } from '../src/account/screens/OpenAccountComputer'
import { computersServiceUrl } from '../src/account/sign-in-service-url'
import { firstParam } from '../src/navigation/route-param-reader'

/** A computer of the account that this phone can't get into yet. */
function OpenComputerScreen() {
  const router = useRouter()
  const params = useLocalSearchParams<{ key?: string | string[]; renew?: string | string[] }>()
  const key = firstParam(params.key)
  const onOpened = useCallback(
    (hostId: string) => router.replace(`/h/${encodeURIComponent(hostId)}`),
    [router]
  )
  return key ? (
    <OpenAccountComputer
      publicKey={key}
      renew={firstParam(params.renew) === '1'}
      onOpened={onOpened}
    />
  ) : (
    <ToHome />
  )
}

function ToHome() {
  return <Redirect href="/" />
}

export default computersServiceUrl ? OpenComputerScreen : ToHome
