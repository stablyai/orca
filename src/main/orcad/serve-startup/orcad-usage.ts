import {
  DEFAULT_WS_PORT,
  WS_BIND_HOST_LOOPBACK
} from '../../runtime/rpc/server/runtime-rpc-pairing-types'

export const ORCAD_USAGE = `orcad — the Orca runtime served without Electron.

Usage: orcad [options]

Options:
  --port <n>               WebSocket port, 0-65535; 0 picks a free port.
                           Defaults to ${DEFAULT_WS_PORT}, with a fallback if unavailable.
  --bind <ip>              Literal IP to bind (default ${WS_BIND_HOST_LOOPBACK}, local only).
                           Use an SSH port-forward or a network IP for remote access.
  --pairing-address <addr> Address advertised in pairing offers when different
                           from the bind address (for example, a public hostname).
  --allow-public           Accept clients from public addresses. Without it only
                           localhost, LAN and Tailscale addresses connect, unless a
                           paired device has already connected from a public one.
  --refuse-public          Refuse public addresses even when older pairings, a
                           remembered public connection or --pairing-address
                           would accept them.
  --json                   Print the one-line server readiness JSON to stdout.
  --no-pairing             Do not create a client pairing offer at startup.
  --mobile-pairing         Create a mobile-scoped pairing offer with a QR code.
  --grant-desktop-control  Allow desktop control in the default runtime offer;
                           cannot combine with --no-pairing or --mobile-pairing.
  --recipe-json            Print only the VM recipe line; requires --project-root.
  --project-root <dir>     Existing absolute project directory for --recipe-json.
  --web-client-root <dir>  Serve the browser client from this directory (holds web-index.html).
  --version, -v            Print the server version and exit without starting the server.
  --help, -h               Print this text and exit without starting the server.
  --reclaim-stale-lock [--yes]
                           Without starting the server, check whether this data root's
                           instance lock belongs to an orcad that stopped (same host,
                           an earlier boot, nothing answering; or a replaced container
                           whose socket is dead) and, with --yes, clear it.

Environment:
  ORCA_USER_DATA           Data directory for this instance's profile and state.
  NODE_USE_SYSTEM_CA       Set to 0 to stop orcad from adding host OS
                           certificates to its own HTTPS calls (does not
                           remove the runtime's own trust).
`
