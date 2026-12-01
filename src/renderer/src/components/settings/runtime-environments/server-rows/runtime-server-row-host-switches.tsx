import {
  PairedHostServerAccessSwitches,
  usePairedHostServers
} from '../pairing/PairedHostServerAccessSwitches'

/** A server that runs agents here is paired to servers of its own: their switches, for its row's
 *  footer; null when it is paired to none. */
export function useRuntimeServerRowHostSwitches(
  environmentId: string,
  hostName: string
): React.JSX.Element | null {
  const servers = usePairedHostServers(environmentId)
  return servers.length > 0 ? (
    <PairedHostServerAccessSwitches
      environmentId={environmentId}
      hostName={hostName}
      servers={servers}
    />
  ) : null
}
