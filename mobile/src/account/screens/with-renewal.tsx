import { useLocalSearchParams } from 'expo-router'
import type { ComponentType } from 'react'
import { firstParam } from '../../navigation/route-param-reader'
import { useRenewRefusedComputer } from '../computers/use-renew-refused-computer'
import { computersServiceUrl } from '../sign-in-service-url'
import { OpenAccountComputer } from './OpenAccountComputer'

/** `Screen` of one host, and in its place the renewal while that host refuses the phone; just `Screen` while sign-in is off. */
export function withRenewal(Screen: ComponentType): ComponentType {
  if (!computersServiceUrl) {
    return Screen
  }
  return function RenewingScreen() {
    const { hostId } = useLocalSearchParams<{ hostId?: string | string[] }>()
    const { refused, renewed } = useRenewRefusedComputer(firstParam(hostId))
    return refused ? (
      <OpenAccountComputer publicKey={refused} renew onOpened={renewed} />
    ) : (
      <Screen />
    )
  }
}
