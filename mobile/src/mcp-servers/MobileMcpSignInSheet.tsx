// Sign in to a server from the phone: the bots' paste-back page, run by the host's own sign-in for
// that server. Closing the sheet ends the host's attempt with it.
import { useMemo } from 'react'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import {
  HostOfflineBanner,
  useHostOfflineBanner
} from '../components/host-connection/HostOfflineBanner'
import { MobileBotToolSignInPage } from '../bots/tools/MobileBotToolSignInPage'
import { usePhoneToolSignIn } from '../bots/tools/use-bot-tool-phone-sign-in'
import { useClientState } from '../query/host-mutation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { mcpServerSignInOps, type PhoneMcpServer } from './mcp-server-operations'
import { mcpServerTitle } from './mcp-server-words'

/** The server to sign in to: its id in the host's list, and what names it. */
export type McpSignInTarget = Pick<PhoneMcpServer, 'id' | 'name' | 'detail'> &
  Partial<Pick<PhoneMcpServer, 'transport'>>

type Props = {
  client: RpcClient | null
  server: McpSignInTarget | null
  hostName: string
  online: boolean
  onClose: () => void
  /** Gets the server's title, for the toast. */
  onSignedIn: (title: string) => void
}

export function MobileMcpSignInSheet(props: Props) {
  return (
    <BottomDrawer visible={props.server !== null} onClose={props.onClose}>
      {props.server ? <SignIn {...props} server={props.server} /> : null}
    </BottomDrawer>
  )
}

function SignIn(props: Props & { server: McpSignInTarget }) {
  const { client, server } = props
  const title = mcpServerTitle(server)
  const owned = useMemo(() => mcpServerSignInOps(server.id), [server.id])
  const clientState = useClientState(client)
  const connState = props.online
    ? 'connected'
    : clientState === 'connected'
      ? 'disconnected'
      : clientState
  const lastConnectedAt = client?.getLastConnectedAt() ?? null
  const offlineBanner = useHostOfflineBanner({
    client,
    connState,
    lastConnectedAt,
    // Only a first connect that failed is sure: a resume or a brief drop reads as disconnected too.
    outage: !props.online && connState === 'disconnected' && lastConnectedAt === null,
    forceReconnect: null,
    hasData: true,
    asOf: null
  })
  const signIn = usePhoneToolSignIn({
    client,
    owned,
    held: null,
    hostName: props.hostName,
    onSignedIn: () => props.onSignedIn(title)
  })
  return (
    <MobileBotToolSignInPage
      app={title}
      hostName={props.hostName}
      signIn={signIn}
      disabled={!props.online}
      banner={
        offlineBanner ? (
          <HostOfflineBanner
            hostName={props.hostName}
            offline={offlineBanner.offline}
            asOf={null}
            onRetry={offlineBanner.retry}
          />
        ) : null
      }
      onClose={() => {
        signIn.cancel()
        props.onClose()
      }}
    />
  )
}
