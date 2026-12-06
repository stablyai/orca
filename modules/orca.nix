# Orca: the agentic development environment, as NixOS services.
#
# `orca serve` is the headless runtime server. It is the CLI's documented
# separate-from-the-desktop mode, and its flags name the pieces a server
# instance needs: --port, --bind, --pairing-address, --allow-public /
# --refuse-public, --mobile-pairing, --grant-desktop-control, --project-root,
# and --supervise, which is explicitly "for service managers (launchd,
# systemd)".
#
# The option tree follows opencode-nix, which this was written next to: one
# service per named server instance, `defaultOptions` for the install-wide
# defaults, forced directives stated once, and `serviceConfig` as the escape
# hatch. Where it differs, the differences come from orca rather than from
# taste, and they are marked.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.orca-server;

  inherit (lib)
    concatMap
    escapeShellArg
    escapeShellArgs
    filterAttrs
    mkIf
    mkOption
    mkPackageOption
    mkEnableOption
    nameValuePair
    optional
    types
    ;

  # ---------------------------------------------------------------------------
  # The service plan.
  #
  # Everything that decides *what* a server instance runs, as plain data: the
  # identity it runs under, the argument list, the environment and the
  # assertions that must hold. It mentions neither systemd, nor the package,
  # nor the module system, so a question about what will actually run is
  # answered by evaluating the plan rather than a system closure.
  # ---------------------------------------------------------------------------

  # Who the instance runs as, and whether this module owns that identity. One
  # rule, stated once: the unit, users.users and users.groups all read it from
  # here instead of restating it, and every path the unit derives — the
  # profile, the supervisor's brake — composes from stateDir below.
  identityOf =
    name: server:
    let
      serviceName = "orca-server-${name}";
      managedUser = server.user == null;
      # Everything the instance writes goes here: the Electron profile, the
      # agent data, the orcad artifacts it materialises for remote hosts.
      stateDir = "/var/lib/${serviceName}";
    in
    {
      # A user the module names is a user the module creates. Naming one
      # yourself hands both the user and the group back to the caller.
      user = if managedUser then serviceName else server.user;

      group =
        if server.group != null then
          server.group
        else if managedUser then
          serviceName
        else
          # The caller named a user; their group is that user's own.
          server.user;

      managedUser = managedUser;
      # The module only creates the group it names. Supplying `group`
      # explicitly means the caller already has one.
      managedGroup = managedUser && server.group == null;

      serviceName = serviceName;
      stateDir = stateDir;
      # --supervise's crash brake, inside the profile the unit fences the
      # whole instance behind.
      brakeFile = "${stateDir}/profile/serve-supervisor-brake.json";
    };

  # opencode takes the port from --port and reads the address from --bind, so
  # neither is in the environment. What has to be there is the profile: the
  # orcad runtime materialises its per-platform daemon builds under
  # $ORCA_USER_DATA_PATH/orcad-artifacts and verifies them by sha256 on upload,
  # so an instance whose profile wandered outside the state directory would
  # both lose them on reboot and hand the service user a directory it may not
  # own.
  #
  # HOME and the remaining XDG directories are pinned for the same reason: the
  # default for each of them is under a home directory a system user does not
  # necessarily own writable, and Electron writes the profile on every start.
  mkEnv =
    name: server: identity:
    [
      "ORCA_USER_DATA_PATH=${identity.stateDir}/profile"
      "HOME=${identity.stateDir}"
      "XDG_DATA_HOME=${identity.stateDir}/data"
      "XDG_CACHE_HOME=${identity.stateDir}/cache"
      "XDG_STATE_HOME=${identity.stateDir}/state"
      # orcad's runtime is a plain FHS binary: NixOS can only exec it with
      # nix-ld, whose loader and library path the host exports as session
      # variables — which never reach a systemd system service.
      "ORCA_SERVE_RUNTIME=electron"
    ]
    # Re-export them when the host enables nix-ld, or orcad's preflight fails
    # and serve falls back to Electron without a word saying why.
    ++ lib.optionals (config.environment.sessionVariables ? NIX_LD) [
      "NIX_LD=${config.environment.sessionVariables.NIX_LD}"
      "NIX_LD_LIBRARY_PATH=${config.environment.sessionVariables.NIX_LD_LIBRARY_PATH}"
    ]
    ++ concatMap (k: [ "${k}=${server.extraEnv.${k}}" ]) (builtins.attrNames server.extraEnv)
    ++ [ "PATH=/run/current-system/sw/bin" ];

  # The argument list, in the order the unit must see it. Every element is a
  # separate entry, so joining with escapeShellArgs keeps a pairing address
  # containing a space one argument.
  mkArgv =
    name: server:
    [
      "serve"
      "--port"
      (toString server.port)
      "--bind"
      server.bindHost
    ]
    ++ optional (server.pairingAddress != null) "--pairing-address"
    ++ optional (server.pairingAddress != null) server.pairingAddress
    ++ optional server.allowPublic "--allow-public"
    ++ optional server.refusePublic "--refuse-public"
    ++ optional server.mobilePairing "--mobile-pairing"
    ++ optional server.grantDesktopControl "--grant-desktop-control"
    ++ [
      "--project-root"
      (toString server.projectRoot)
    ]
    ++ optional server.supervise "--supervise";

  # Failing loudly beats a unit that boots into a refusal. --allow-public and
  # --refuse-public are refused by the CLI as a pair, and --mobile-pairing
  # needs the socket reachable, which a loopback --bind is not.
  mkAssertions = name: server: [
    {
      assertion = !(server.allowPublic && server.refusePublic);
      message = "services.orca-server.servers.${name}: --allow-public and --refuse-public cannot be combined; orca serve refuses that pair.";
    }
    {
      assertion = !server.mobilePairing || server.bindHost == "0.0.0.0";
      message = "services.orca-server.servers.${name}.mobilePairing needs the service reachable from off this host, so set bindHost = \"0.0.0.0\" alongside it.";
    }
  ];

in
{
  options.services.orca-server =
    let
      # Defaults for every option that is a fact about the install rather than
      # about one instance. An instance that does not set an option inherits it
      # from here. `enable`, `user`, `group`, `pairingAddress`,
      # `grantDesktopControl`, `projectRoot` and `serviceConfig` are
      # deliberately not shareable: they describe a single server.
      shared = {
        port = mkOption {
          type = types.port;
          default = 6768;
          description = "Default HTTP port for all server instances.";
        };

        bindHost = mkOption {
          type = types.str;
          default = "127.0.0.1";
          description = ''
            Default network interface for all server instances. A literal IP,
            a Tailscale address, or `0.0.0.0`.
          '';
        };

        extraEnv = mkOption {
          type = types.attrsOf types.str;
          default = { };
          description = "Default extra environment variables for all server instances.";
        };
      };
    in
    {
      package = mkPackageOption pkgs "orca-ide" {
        extraDescription = ''
          The package this flake builds. It has to come from `overlays.default`:
          nixpkgs already spends `pkgs.orca` on the GNOME Orca screen reader, so
          the attribute is spelled after the deb's package name and a
          configuration without the overlay fails at evaluation instead of
          running the wrong binary.

          Orca is an Electron application packaged from the released `.deb`, so
          it is a large closure and rebuilding it from source is not an option.
          Both entry points come from it: `orca-ide` launches the desktop app
          and `orca` is the CLI the service runs.
        '';
      };

      desktop = mkOption {
        description = ''
          Install the desktop application. Off by default: the point of this
          module is the headless server, and a desktop session has no use for
          one.
        '';
        default = { };
        type = types.submodule {
          options = {
            enable = mkEnableOption "the Orca desktop application in the system environment";

            atSpi2 = mkOption {
              type = types.bool;
              default = true;
              description = ''
                Enable `services.gnome.at-spi2-core` while the desktop app is
                installed. Orca's computer-use surface drives the desktop over
                AT-SPI, and upstream's own packaging notes tell you to enable
                it by hand; a desktop install without it starts and then cannot
                see anything.
              '';
            };
          };
        };
      };

      defaultOptions = shared;

      servers = mkOption {
        type = types.attrsOf (
          types.submodule (
            { name, ... }:
            {
              options = {
                enable = mkEnableOption "Orca server instance";

                port = mkOption {
                  type = types.port;
                  default = cfg.defaultOptions.port;
                  description = ''
                    Port the runtime server listens on. With `--port` an
                    occupied port is an error rather than a move to the next
                    free one.
                  '';
                };

                bindHost = mkOption {
                  type = types.str;
                  default = cfg.defaultOptions.bindHost;
                  description = "Interface the runtime server listens on.";
                };

                pairingAddress = mkOption {
                  type = types.nullOr types.str;
                  default = null;
                  example = "100.64.1.20";
                  description = ''
                    Address advertised to clients. Changes only what a client
                    dials; use a reachable LAN, Tailscale, SSH-forward or
                    reverse-proxy endpoint. null advertises what `--bind` gave.
                  '';
                };

                allowPublic = mkOption {
                  type = types.bool;
                  default = false;
                  description = ''
                    Accept clients from public addresses. Off by default:
                    orca already accepts localhost, the private ranges and
                    Tailscale, and a public address turns the runtime into
                    something exposed. The server has no unauthenticated mode,
                    but pairing is what authorises a client.
                  '';
                };

                refusePublic = mkOption {
                  type = types.bool;
                  default = false;
                  description = "Refuse public addresses in every case. Cannot be combined with `allowPublic`.";
                };

                mobilePairing = mkOption {
                  type = types.bool;
                  default = false;
                  description = ''
                    Print a mobile-scoped pairing QR and link instead of the
                    default pairing link. Needs the service reachable from off
                    this host, so set `bindHost = "0.0.0.0"` with it.
                  '';
                };

                grantDesktopControl = mkOption {
                  type = types.bool;
                  default = false;
                  description = ''
                    Let a paired client drive this machine's desktop. Off by
                    default: a paired client is otherwise confined to the
                    runtime, and this option hands it the desktop.
                  '';
                };

                projectRoot = mkOption {
                  type = types.path;
                  default = "/";
                  description = ''
                    Directory orca treats as the project root: the working
                    directory of the runtime server, and where agents start.
                  '';
                };

                supervise = mkOption {
                  type = types.bool;
                  default = true;
                  description = ''
                    Pass `--supervise`, which upstream documents as being for
                    service managers: orca restarts the server itself with
                    growing delays, waits while an update replaces the app, and
                    exits 0 after six failures in fifteen minutes so the manager
                    stops too. Set false to let systemd own restarts instead.
                    The unit clears the give-up brake at every activation
                    (`ExecStartPre`), so a restart after the cause is fixed
                    starts instead of refusing forever; within one activation
                    the six-failure limit still bounds a live crash loop.
                  '';
                };

                extraEnv = mkOption {
                  type = types.attrsOf types.str;
                  default = cfg.defaultOptions.extraEnv;
                  description = ''
                    Extra environment variables for the service. Added after
                    the ones the module sets and before `PATH`.
                  '';
                };

                openFirewall = mkOption {
                  type = types.bool;
                  default = false;
                  description = ''
                    Open the firewall for the port this instance listens on.

                    Pairing authorises a client, but the transport is plain
                    HTTP, so leave this closed unless the port is already
                    behind TLS or a private network.
                  '';
                };

                user = mkOption {
                  type = types.nullOr types.str;
                  default = null;
                  description = ''
                    System user the service runs as. When null, the module
                    creates `orca-server-<name>` and runs the service as it.

                    Setting this hands both the user and the group back to
                    you: the module then creates neither, so both have to
                    exist already.
                  '';
                };

                group = mkOption {
                  type = types.nullOr types.str;
                  default = null;
                  description = ''
                    System group the service runs as. When null, the group is
                    the effective user's own group.

                    Setting this means the module creates no group, so it has
                    to exist already.
                  '';
                };

                serviceConfig = mkOption {
                  type = types.attrs;
                  default = { };
                  example = {
                    After = [
                      "network-online.target"
                      "tailscaled.service"
                    ];
                    MemoryMax = "4G";
                  };
                  description = ''
                    Custom systemd directives, merged under the ones the module
                    sets. Any directive may be set; the following are always
                    taken from the module and cannot be overridden: `Type`,
                    `User`, `Group`, `ExecStart`, `ExecStartPre`,
                    `WorkingDirectory`, `StateDirectory` and `Environment`.

                    Commonly useful here: `After`, `Wants`, `Requires`,
                    `MemoryMax`, `Nice`, `SupplementaryGroups`. Freeform on
                    purpose: ADR 0001 in NIX.md records why typing the values
                    would not catch directive-name typos.
                  '';
                };
              };
            }
          )
        );
        default = { };
        example = lib.literalExpression ''
          {
            default = {
              enable = true;
              bindHost = "0.0.0.0";
              mobilePairing = true;
            };
          }
        '';
        description = ''
          Named Orca server instances. Each enabled entry produces the systemd
          service `orca-server-<name>.service` and, unless you set
          {option}`user`, the system user and group `orca-server-<name>`.

          The name is also the profile: the instance's Electron profile, agent
          data and orcad artifacts all live under
          `/var/lib/orca-server-<name>`, so two instances never share a lock.
        '';
      };
    };

  config =
    let
      # Only enabled instances take part: a disabled one is inert, so its
      # misconfiguration must not block the build.
      enabled = filterAttrs (n: s: s.enable) cfg.servers;
    in
    lib.mkMerge [
      (mkIf (enabled != { }) {
        assertions = lib.concatLists (lib.mapAttrsToList mkAssertions enabled);

        networking.firewall.allowedTCPPorts = lib.concatMap (
          server: lib.optional server.openFirewall server.port
        ) (lib.attrValues enabled);

        users.users = lib.mapAttrs' (
          name: server:
          let
            identity = identityOf name server;
          in
          lib.nameValuePair identity.user {
            isSystemUser = true;
            group = identity.group;
            home = identity.stateDir;
            # systemd's StateDirectory creates it with the right ownership at
            # activation; the module does not.
            createHome = false;
          }
        ) (filterAttrs (n: s: (identityOf n s).managedUser) enabled);

        users.groups = lib.mapAttrs' (
          name: server:
          let
            identity = identityOf name server;
          in
          lib.nameValuePair identity.group { }
        ) (filterAttrs (n: s: (identityOf n s).managedGroup) enabled);

        systemd.services = lib.mapAttrs' (
          name: server:
          let
            identity = identityOf name server;
            argv = mkArgv name server;
            # `orca` is the CLI, not `orca-ide`: the desktop binary would need a
            # desktop login the service does not have.
            command = "${cfg.package}/bin/orca ${escapeShellArgs argv}";
          in
          lib.nameValuePair "orca-server-${name}" {
            description = "Orca Server: ${name}";
            wantedBy = [ "multi-user.target" ];
            after = [ "network-online.target" ];
            wants = [ "network-online.target" ];

            # `Restart` and the other caller-serviceable defaults sit in the
            # first block only, so `serviceConfig` can override them; the
            # directives that carry a secret, or that would detach the unit
            # from the options describing it, come last and always win.
            serviceConfig = {
              Type = "exec";

              # --supervise has orca restart the server itself, with growing
              # delays, and exit 0 once it gives up so the manager stops too.
              # Restarting on orca's behalf would fight that contract.
              Restart = lib.mkDefault "no";
              PrivateTmp = lib.mkDefault true;
            }
            // server.serviceConfig
            // {
              User = identity.user;
              Group = identity.group;
              ExecStart = command;

              # --supervise refuses to start after six failures in fifteen
              # minutes until a new build or --force arrives, so a stale brake
              # turns every later restart into a silent no-op. Clearing it at
              # activation is the manager agreeing the cause is fixed; the
              # six-failure limit inside a start still holds, so a live crash
              # loop cannot spin the unit.
              ExecStartPre = "-${pkgs.coreutils}/bin/rm -f ${identity.brakeFile}";

              WorkingDirectory = toString server.projectRoot;

              # The Electron profile, the agent data and the orcad artifacts
              # are all under it.
              StateDirectory = identity.serviceName;

              Environment = mkEnv name server identity;
            };
          }
        ) enabled;
      })

      # The desktop app is independent of any server instance: you can run the
      # GUI without a headless service, and vice versa.
      (mkIf cfg.desktop.enable {
        environment.systemPackages = [ cfg.package ];

        # Orca's computer-use surface drives the desktop over AT-SPI. Upstream's
        # own packaging notes tell you to enable this by hand, so the module does
        # it rather than leaving a desktop install that cannot see anything.
        services.gnome.at-spi2-core.enable = lib.mkIf cfg.desktop.atSpi2 true;
      })
    ];

  # The maintainer set is shared with the flake and the VM test; the reason it
  # is spelled out rather than taken from `lib.maintainers` lives in that file.
  meta = {
    maintainers = builtins.attrValues (import ../nixos/maintainers.nix);
  };
}
