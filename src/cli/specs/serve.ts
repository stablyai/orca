import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import {
  SERVE_CHROMIUM_SWITCHES,
  SERVE_CHROMIUM_VALUE_SWITCHES
} from '../runtime/serve/startup/serve-chromium-switches'

export const SERVE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['serve'],
    summary: 'Start an Orca runtime server without opening a desktop window',
    rootHelp: { section: 'Startup', summary: 'Start a headless Orca runtime server' },
    usage:
      'orca serve [--port <port>] [--bind <ip>] [--pairing-address <host>] [--allow-public | --refuse-public] [--mobile-pairing] [--no-pairing] [--grant-desktop-control] [--no-browser | --browser-sidecar <on-demand|eager|off>] [--project-root <path>] [--recipe-json] [--supervise] [--force] [--reclaim-stale-lock [--data-root <dir>] [--yes]] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'port',
      'bind',
      'pairing-address',
      'allow-public',
      'refuse-public',
      'mobile-pairing',
      'no-pairing',
      'grant-desktop-control',
      'no-browser',
      'browser-sidecar',
      'project-root',
      'recipe-json',
      'supervise',
      'force',
      'reclaim-stale-lock',
      'data-root',
      'yes',
      ...SERVE_CHROMIUM_SWITCHES,
      ...SERVE_CHROMIUM_VALUE_SWITCHES
    ],
    booleanFlags: ['no-browser', ...SERVE_CHROMIUM_SWITCHES],
    notes: [
      'Runs in the foreground and prints the bound endpoint, advertised endpoint, and pairing status. Stop it with Ctrl+C.',
      'By default on orcad, the browser sidecar starts on demand on the first browser command that needs it and shuts down after 5 minutes with no open pages, active operations, or active screencast streams. Pass --no-browser (or --browser-sidecar off / ORCA_BROWSER_SIDECAR=off) to disable it completely, or --browser-sidecar eager (or ORCA_BROWSER_SIDECAR=eager) to keep it started from boot without idle shutdown. Set ORCA_BROWSER_IDLE_TIMEOUT_MS to change the idle timeout in milliseconds (clamped between 1000 and 86400000; 0 disables idle shutdown; invalid values fall back to 300000). For installed services, ORCA_BROWSER_SIDECAR is written into the generated unit, while ORCA_BROWSER_IDLE_TIMEOUT_MS must be set in the service manager environment.',
      'Set ORCA_USER_DATA_PATH to a private, persistent directory on local disk if your home filesystem cannot host Unix sockets or SQLite shared memory. This selects a separate profile. --data-root only applies to --reclaim-stale-lock.',
      'On Linux, --user-data-dir <dir> does the same as ORCA_USER_DATA_PATH. Other Chromium switches, such as --no-sandbox and --proxy-server, apply only with ORCA_SERVE_RUNTIME=electron. To use a proxy, set HTTPS_PROXY and HTTP_PROXY, and NO_PROXY=localhost,127.0.0.1.',
      'With --port, serve exits with an error when that port is already in use. Without it, serve uses 6768 and moves to another port when 6768 is taken.',
      '--pairing-address changes only the client-advertised address; use a reachable LAN, Tailscale, SSH-forward, or reverse-proxy endpoint.',
      '--bind controls the interface the runtime listens on; it accepts a literal IP such as 127.0.0.1, a Tailscale address, or 0.0.0.0. --mobile-pairing needs no --bind, --bind 0.0.0.0, or a network interface address such as a Tailscale IP; it never widens a pinned --bind.',
      'Serve accepts clients from localhost, LAN (10/8, 172.16/12, 192.168/16, link-local, fc00::/7) and Tailscale (100.64/10, fd7a:115c:a1e0::/48) addresses. Public addresses are also accepted with --allow-public, when --pairing-address is a hostname or public IP, once a paired device has connected from one, or while devices paired before this check existed remain paired. Addresses inside a network prefix of one of this host interfaces (for example same-network global IPv6) count as LAN. --refuse-public refuses public addresses in every case and cannot be combined with --allow-public. The startup log states which applies.',
      'Use --recipe-json with --project-root from VM recipes to print the recipe result JSON and leave the server running.',
      'Use --mobile-pairing to print a mobile-scoped pairing QR/link instead of the default runtime-environment pairing link. Without --pairing-address it advertises the LAN or Tailscale address `orca pair --mobile` picks. To pair later without restarting, run `orca pair`.',
      'Each start prints a new link and retires the unused one the previous start printed.',
      'On a packaged macOS app serve runs Electron, which needs a desktop login; over SSH with nobody logged in, set ORCA_SERVE_RUNTIME=orcad to run the Node server instead (it has no in-app updater).',
      "Without --grant-desktop-control, Orca won't drive this machine's desktop (orca computer) for a paired client. Anything with a terminal here can, and a paired client can open terminals.",
      'When the web client bundle is available, the server also prints a browser URL with the pairing data embedded.',
      'Exits with code 3, without starting anything, when another Orca already serves this profile or cannot be shown to have stopped.',
      "--reclaim-stale-lock starts nothing. When a start refuses because this profile's lock may belong to an Orca on another machine sharing this home (for example after a reboot, on a network home), it checks that the lock was written on a host with this name in an earlier boot, was last written or refreshed at least 5 minutes ago, and that nothing answers on this machine at its holder's endpoints. A lock from this boot but another PID namespace, such as a replaced container's, qualifies instead when the socket its holder served in the data root no longer has a listener. The checks for an earlier boot cannot rule out another machine with the same host name, so it then only prints what it found (exit 2); add --yes, once you are sure no other machine sharing this home runs Orca for this profile, to clear it (exit 0). It exits 1 when a check fails and 4 when there is no lock. --data-root names the data root the refusal printed. --json prints the status (none, eligible, refused or reclaimed). Linux only.",
      'On macOS, after Orca serve aborts at startup (it could not register with Launch Services), later runs from the same environment refuse for 30 minutes with exit code 78. Use --force to try anyway.',
      '--supervise is for service managers (launchd, systemd). Orca serve then restarts the server itself with growing delays instead of exiting when it stops, waits while an update replaces the app, and waits while another Orca serves this profile. On the orcad runtime (the default), a supervised server does not start without its terminal daemon, because terminals outside it would not survive a restart; that counts as a failure. After 6 failures in 15 minutes it gives up and exits with code 0 so the manager stops too, and later supervised runs refuse until a new build is installed or --force is passed. Not available on Windows yet.',
      "Copies of a machine image share the server's pairing identity. Set ORCA_INSTANCE_ID to a value unique to each instance, or run `orca serve reset-identity` on each copy.",
      'Experimental and off by default: set ORCA_TERMINAL_PROCESS_CEILING=<n> (64 or more) before the terminal host starts to have the OS cap how many processes each terminal may run (Linux, through a systemd user scope per terminal, which needs a user manager that outlives logout; Windows, through a job per terminal). `orca serve` reports the ceiling as on or off, with the reason.',
      'Off by default: set ORCA_TERMINAL_MEMORY_MAX=<size> (256M or more) and ORCA_TERMINAL_MEMORY_SWAP_MAX=<size> (0 for no swap) before the terminal host starts to cap the memory and swap of each terminal on Linux, through the same per-terminal systemd user scope. A terminal over its limit has its largest process OOM-killed; the host and other terminals keep running. Sizes take K, M, G or T. A limit the host cannot enforce is skipped and logged in the terminal host log. No effect on macOS or Windows.',
      "The orcad server adds the host OS certificate store to its own HTTPS calls unless Node certificate settings are configured; set NODE_USE_SYSTEM_CA=0 to stop Orca from adding them (does not remove the runtime's own trust)."
    ],
    examples: [
      'orca serve',
      'orca serve --json',
      'orca serve --project-root /workspace/repo --pairing-address wss://sandbox.example.com --recipe-json',
      'orca serve --port 6768 --bind 100.64.1.20 --pairing-address 100.64.1.20',
      'orca serve --pairing-address 100.64.1.20 --mobile-pairing',
      'orca serve --reclaim-stale-lock'
    ]
  },
  {
    path: ['serve', 'restore', 'resume'],
    summary: 'Resume automatic terminal restores that this host paused',
    usage: 'orca serve restore resume [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'After its terminal host stops unexpectedly, or while it is overloaded, Orca keeps restored agent sessions asleep instead of starting them all at once. Each one resumes when you open it.',
      'This clears that pause so automatic restores start again, within the normal limits. It talks to the Orca running on this machine and never starts a server.',
      'It also lists restores from an older Orca client that this host refused, with the command that resumes each one.'
    ],
    examples: ['orca serve restore resume', 'orca serve restore resume --json']
  },
  {
    path: ['serve', 'reset-identity'],
    summary: "Give this machine's Orca server a new pairing identity",
    usage: 'orca serve reset-identity [--yes] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'yes'],
    notes: [
      'Replaces the pairing key and installation id and removes every paired device, so clients must pair again. Use it on each copy of a machine image that was made after Orca had run, so the copies stop sharing one identity.',
      'Asks for confirmation in a terminal; pass --yes to skip it. Stop Orca (the desktop app or `orca serve`) for this profile first; the command refuses while it runs.',
      'To have each copy rotate on its own instead, start `orca serve` with ORCA_INSTANCE_ID set to a value unique to that instance (for example the cloud-init instance id). When the value differs from the one recorded with the current identity, Orca rotates it at startup. The first value seen is only recorded, and an unset variable never rotates anything.'
    ],
    examples: ['orca serve reset-identity', 'orca serve reset-identity --yes']
  },
  {
    path: ['serve', 'service', 'install'],
    summary: 'Run orca serve as a per-user background service that restarts itself',
    usage:
      'orca serve service install [--port <port>] [--bind <ip>] [--pairing-address <host>] [--allow-public | --refuse-public] [--no-browser | --browser-sidecar <on-demand|eager|off>] [--command <path>] [--force] [--dry-run] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'port',
      'bind',
      'pairing-address',
      'allow-public',
      'refuse-public',
      'no-browser',
      'browser-sidecar',
      'command',
      'force',
      'dry-run'
    ],
    booleanFlags: ['no-browser'],
    notes: [
      'macOS writes a LaunchAgent; Linux writes a systemd user unit. Both run `orca serve --supervise --no-pairing` for this profile, so the server restarts with growing delays and gives up after repeated failures instead of looping.',
      'The service never prints a pairing link to its log. Pair clients with `orca pair` while it runs, or from the desktop app.',
      'On Linux the service stops at logout unless lingering is on (`loginctl enable-linger`); install reports it.',
      "Reinstalling replaces a stock unit and clears a previous give-up. Customized or unmanaged Linux systemd units are preserved unless --force is passed. --command defaults to the installed Orca app's `orca` command on PATH (`orca-ide` on Linux) and must not be a launcher tied to one Orca version. --dry-run prints the unit without installing it.",
      "Needs the Orca app installed on this machine. The `orca` command in an Orca terminal on an SSH host belongs to that connection's server and cannot install a service.",
      'Not available on Windows yet.'
    ],
    examples: [
      'orca serve service install',
      'orca serve service install --port 6768 --bind 127.0.0.1 --dry-run'
    ]
  },
  {
    path: ['serve', 'service', 'status'],
    summary: "Show whether this profile's orca serve service is running",
    usage: 'orca serve service status [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Reports live, exited, or unverifiable (when the service manager cannot be asked), plus why the supervisor gave up if it did.'
    ],
    examples: ['orca serve service status', 'orca serve service status --json']
  },
  {
    path: ['serve', 'service', 'uninstall'],
    summary: "Stop and remove this profile's orca serve service",
    usage: 'orca serve service uninstall [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Stops the service and removes its unit file. The terminal daemon and its sessions keep running.'
    ],
    examples: ['orca serve service uninstall']
  }
]
