# Nix packaging and NixOS module

This fork carries a flake that packages Orca and runs its headless runtime
server as a NixOS service. Everything Nix lives in `flake.nix`,
`packages/orca/`, `modules/` and `nixos/tests/`; the upstream tree is
otherwise untouched.

```
flake.nix                  → packages, nixosModules, overlays, lib.maintainers
packages/orca/package.nix  → the package, built from the released .deb
packages/orca/hashes.json  → version and per-arch hashes (the only thing an
                             update touches)
modules/orca.nix           → the NixOS module
nixos/tests/orca.nix       → the VM test
```

## Usage

```nix
{
  inputs.orca.url = "github:gerrydoro/orca-nix";

  # Required: it provides `pkgs.orca-ide`, which the module's `package` option
  # defaults to. Without it evaluation fails with "orca-ide cannot be found in
  # pkgs" rather than silently running the wrong binary.
  nixpkgs.overlays = [ orca.overlays.default ];
}
```

```nix
{
  imports = [ orca.nixosModules.default ];

  services.orca-server.servers.default = {
    enable = true;
    port = 6768;
    bindHost = "127.0.0.1";
  };
}
```

`orca-ide` launches the desktop app; `orca` is the CLI. The service runs the
CLI's `orca serve`, which is the documented headless mode:

```
opencode serve [--port] [--hostname] [--cors]              # opencode
orca    serve [--port] [--bind] [--pairing-address] ...    # orca
```

## What the module manages

`services.orca-server.servers.<name>` — one systemd service per named instance, plus
the system user and group `orca-server-<name>` unless you set `user`.

| Option                | Default       |                                                               |
| --------------------- | ------------- | ------------------------------------------------------------- |
| `port`                | `6768`        | An occupied port is an error, not a move to the next free one |
| `bindHost`            | `"127.0.0.1"` | Literal IP, Tailscale address, or `0.0.0.0`                   |
| `pairingAddress`      | `null`        | What a client dials; changes only the advertised address      |
| `allowPublic`         | `false`       | Accept clients from public addresses                          |
| `refusePublic`        | `false`       | Refuse public addresses in every case                         |
| `mobilePairing`       | `false`       | Mobile-scoped pairing QR; needs `bindHost = "0.0.0.0"`        |
| `grantDesktopControl` | `false`       | Let a paired client drive this machine's desktop              |
| `projectRoot`         | `"/"`         | Working directory of the runtime server                       |
| `supervise`           | `true`        | Pass `--supervise`, upstream's flag for service managers      |
| `extraEnv`            | `{ }`         | Added before `PATH`, which is appended last                   |
| `openFirewall`        | `false`       | Open the TCP port                                             |
| `user` / `group`      | `null`        | Setting either hands identity back to the caller              |
| `serviceConfig`       | `{ }`         | Systemd directives, merged under the module's                 |

Forced directives — the ones that carry a secret or would detach the unit from
the options describing it — are `Type`, `User`, `Group`, `ExecStart`,
`WorkingDirectory`, `StateDirectory` and `Environment`; setting one of them is
ignored. `Restart` and `PrivateTmp` are defaults, so `serviceConfig` can
override them.

`services.orca-server.desktop.enable` installs the GUI into the system environment
and, with `atSpi2` (default on), enables `services.gnome.at-spi2-core` —
Orca's computer-use surface drives the desktop over AT-SPI, and upstream's
packaging notes tell you to enable it by hand.

`services.orca-server.defaultOptions` supplies the default for `port`, `bindHost`
and `extraEnv`. Everything else is per-instance.

## Where the data lives

`/var/lib/orca-server-<name>` holds the whole instance: the Electron profile at
`profile/`, agent data at `data/`, cache at `cache/` and logs at `state/`.
That is not tidiness. Orca fences its profile through `ORCA_USER_DATA_PATH`
and then hands the resolved path to the Electron child as
`ORCA_SERVE_USER_DATA_PATH` to stop it acquiring another profile's lock, and
the `orcad` runtime materialises its per-platform daemon builds under
`$ORCA_USER_DATA_PATH/orcad-artifacts`, verifying them by sha256 when it
uploads them to a remote host. An instance whose profile wandered outside the
state directory would lose them on reboot and hand the service user a
directory it may not own.

The instance name is the profile, which is also why two instances never share
a lock.

## Restarts

`--supervise` is upstream's flag for launchd and systemd: orca restarts the
server itself with growing delays, waits while an update replaces the app, and
exits 0 after six failures in fifteen minutes _so the manager stops too_. The
unit therefore sets `Restart = "no"` by default; restarting on orca's behalf
would fight that contract. Set `supervise = false` to hand restarts back to
systemd.

## Authentication

`orca serve` has no unauthenticated mode and no password option: it prints a
pairing link and QR, and pairing is what authorises a client. So there is no
password delivery to design here, and nothing in the unit holds a secret.

`allowPublic` is off by default. orca already accepts localhost, the private
ranges and Tailscale; a public address turns the runtime into something
exposed, and pairing is the only thing standing in front of it.

## Updating

Bump `version` in `packages/orca/hashes.json`, then re-fetch the hashes:

```sh
nix-prefetch-url https://github.com/stablyai/orca/releases/download/v<new>/orca-ide_<new>_amd64.deb
nix hash convert --hash-algo sha256 --to sri <the printed base32>
```

The naming is `orca-ide_<version>_amd64.deb` and `orca-ide_<version>_arm64.deb`.

Do not pin below v1.4.255: the module passes `--allow-public` /
`--refuse-public`, which the CLI only accepts from that release on — an older
pin boots into `Unknown flag` on every start.

## Checks

```sh
nix flake check          # evaluates every output
nix build .#orca-ide     # builds the package, including its install checks
```

The install checks verify the CLI reports a version and that the computer-use
Python can import AT-SPI, Gdk and GdkPixbuf.

`nixos/tests/orca.nix` is the VM test. Building it runs it — it boots two VMs
and takes minutes — so it is not wired into `flake check`. Run it explicitly:

```sh
nix build --impure --no-link --expr '
  let
    f = builtins.getFlake "/home/gerardo/MyStuff/orca-nix";
    pkgs = import f.inputs.nixpkgs {
      system = "x86_64-linux";
      overlays = [ f.overlays.default ];
    };
  in
  (import "${f.inputs.nixpkgs}/nixos/lib/testing-python.nix" {
    system = "x86_64-linux";
    inherit pkgs;
  }).evalTest {
    imports = [
      ./nixos/tests/orca.nix
      { defaults.imports = [ ./modules/orca.nix ]; }
    ];
    node.pkgs = pkgs;
  }.config.test'
```

`defaults.imports` and `node.pkgs` are what make an out-of-tree module
testable: the module is not in nixpkgs, so the runner imports it into every
node, and the node has to be handed this flake's package set to resolve
`pkgs.orca-ide`. `config.test` is the driver derivation: `nix build` executes
it, which is what boots the VMs.

## Known limitations

- Only the two Linux arches are packaged; `aarch64-linux` is untested here,
  and `aarch64-darwin` is not packaged at all — the releases publish amd64
  and arm64 debs.
- The package is built from the released `.deb`, not from source. That is
  deliberate: the tree is a pnpm monorepo with a bundled orcad runtime, and
  building it would be a multi-hour job that breaks on every upstream change.
  The consequence is `sourceProvenance = [ binaryNativeCode ]`.
- `chrome-sandbox` is removed, because it needs setuid root and a store path
  can never have it. Electron falls back to user namespaces, which the kernel
  may refuse; the sandbox is a security boundary, not a feature.
- `orca serve` still polls the GitHub release feed for self-updates, and with
  `--supervise` it waits while an update replaces the app. On NixOS that
  replacement can never land — the package is a store path — so updates come
  through this flake's input, and the wait is a no-op rather than a fault.

## Why the namespace is `services.orca-server`

`services.orca` is already taken: nixpkgs declares `services.orca.enable` and
`services.orca.package` for the **GNOME Orca screen reader**, an accessibility
tool with nothing to do with this product, and `pkgs.orca` is likewise the
screen reader. So the module lives under `services.orca-server`, and the
flake's overlay spells its package attribute `orca-ide`, after the deb.

That second spelling is the one that keeps a mistake from being invisible. Had
the overlay overridden `orca` instead, a configuration that imported the module
without applying the overlay would have resolved `pkgs.orca` to the screen
reader and handed `--port` to a binary that cannot parse it — a runtime failure
with nothing pointing at the cause. An attribute that does not exist fails at
evaluation, with `orca-ide cannot be found in pkgs`.
