// Sign in to a server from the phone: the bots' paste-back page, run by the host's own sign-in for
// that server. Closing the sheet ends the host's attempt with it.
import { useMemo, useState } from 'react'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { RouteOfflineBanner } from '../components/host-connection/RouteOfflineBanner'
import { MobileBotToolSignInPage } from '../bots/tools/MobileBotToolSignInPage'
import { usePhoneToolSignIn } from '../bots/tools/use-bot-tool-phone-sign-in'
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
  const [held, setHeld] = useState(false)
  return (
    <BottomDrawer visible={props.server !== null} onClose={props.onClose} dismissible={!held}>
      {props.server ? <SignIn {...props} server={props.server} onHoldChange={setHeld} /> : null}
    </BottomDrawer>
  )
}

function SignIn(props: Props & { server: McpSignInTarget; onHoldChange: (held: boolean) => void }) {
  const { client, server } = props
  const title = mcpServerTitle(server)
  const owned = useMemo(() => mcpServerSignInOps(server.id), [server.id])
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
      banner={<RouteOfflineBanner host={{ name: props.hostName, client, online: props.online }} />}
      onHoldChange={props.onHoldChange}
      onClose={() => {
        signIn.cancel()
        props.onClose()
      }}
    />
  )
}
