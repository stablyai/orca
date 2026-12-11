/** The account methods that stream, named apart from them so the lazy method groups can route a
 *  stream before loading its methods. */
export const ACCOUNT_STREAMING_METHOD_NAMES = [
  'accounts.subscribe',
  'accounts.antigravityChatSignInSubscribe',
  'accounts.antigravityLoginSubscribe'
]

/** Cloud's sign-in callback tunnels: streaming methods outside `accounts.` that ship in ACCOUNT_METHODS. */
export const ACCOUNT_CALLBACK_TUNNEL_METHOD_NAMES = [
  'network.authCallbackTunnel',
  'network.loopbackCallbackTunnel'
]
