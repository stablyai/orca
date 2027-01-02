{ lib, ... }:
let
  # The module under test imports itself here: the test is then self-contained,
  # runnable through `nix build -L .#orcaVmTest` without the caller merging
  # the module into every node by hand.
  orcaModule = import ../../modules/orca.nix;
in
{
  name = "orca";
  meta.maintainers = builtins.attrValues (import ../maintainers.nix);

  # QEMU falls back to TCG emulation when the host has no KVM, so the test is
  # not restricted to machines with virtualization.
  requiredFeatures.kvm = false;

  nodes = {
    server =
      { ... }:
      {
        imports = [ orcaModule ];

        # nix-ld is how a NixOS host lets orcad's FHS Node exec; the module
        # re-exports its loader variables because session variables never
        # reach a system service. Both halves are asserted below.
        programs.nix-ld.enable = true;

        # Two instances means two Electron trees at once; their startup peak
        # overflows the framework's 1 GiB default, so the node gets 2 GiB.
        virtualisation.memorySize = 2048;

        services.orca-server.servers = {
          default = {
            enable = true;
            port = 6768;
            bindHost = "127.0.0.1";
          };

          # A second instance, to show the module is per-instance rather than
          # global: own unit, own user, own profile under /var/lib/orca-server-<name>.
          second = {
            enable = true;
            port = 6769;
          };

          disabled.enable = false;
        };
      };

    # The identity rule: naming a user hands both the user and the group back
    # to the caller, so the module creates neither.
    customUser =
      { ... }:
      {
        imports = [ orcaModule ];

        services.orca-server.servers.custom = {
          enable = true;
          port = 6768;
          user = "orca-user";
          group = "orca-group";
        };

        users.users.orca-user = {
          isSystemUser = true;
          group = "orca-group";
        };
        users.groups.orca-group = { };
      };
  };

  testScript = ''
    start_all()

    server.wait_for_unit("orca-server-default.service")
    server.wait_for_unit("orca-server-second.service")
    server.wait_for_open_port(6768)
    server.wait_for_open_port(6769)

    with subtest("only enabled instances produce a unit"):
        server.fail("systemctl status orca-server-disabled.service")

    with subtest("each activation clears the supervisor's crash brake"):
        # --supervise refuses to start after six failures in fifteen minutes
        # until a new build or --force, so a restart after a fix must not be a
        # silent no-op. The unit removes the brake before starting.
        server.succeed(
            "grep -Eq '^ExecStartPre=-.*/bin/rm -f /var/lib/orca-server-default/profile/serve-supervisor-brake.json$' "
            "/etc/systemd/system/orca-server-default.service"
        )

    with subtest("the profile lives in the state directory"):
        # ORCA_USER_DATA_PATH fences the Electron profile: orca refuses to
        # start without it, and it is what keeps two instances from sharing a
        # lock.
        env = server.succeed("systemctl show -p Environment --value orca-server-default.service")
        assert "/var/lib/orca-server-default/profile" in env, env
        # Electron is the module's runtime default; nix-ld (asserted next) is what
        # makes the orcad opt-in through extraEnv possible on a NixOS host.
        assert "ORCA_SERVE_RUNTIME=electron" in env, env
        # nix-ld's loader variables reach the unit only through the module:
        # session variables never cross into a systemd system service.
        assert "NIX_LD=/run/current-system" in env, env
        assert "NIX_LD_LIBRARY_PATH=/run/current-system" in env, env
        server.succeed("test -d /var/lib/orca-server-default")

    with subtest("the two instances do not share a profile"):
        a = server.succeed("systemctl show -p Environment --value orca-server-default.service")
        b = server.succeed("systemctl show -p Environment --value orca-server-second.service")
        assert "/var/lib/orca-server-default/" in a, a
        assert "/var/lib/orca-server-second/" in b, b
        assert "/var/lib/orca-server-default/" not in b, b

    with subtest("the unit runs the CLI, not the desktop binary"):
        server.succeed("grep -q '/bin/orca serve' /etc/systemd/system/orca-server-default.service")

    customUser.wait_for_unit("orca-server-custom.service")
    customUser.wait_for_open_port(6768)

    with subtest("a named user disables the module's identity management"):
        customUser.succeed("id orca-user")
        # The module must not have created a user or a group of its own.
        customUser.fail("getent passwd orca-server-custom")
        customUser.fail("getent group orca-server-custom")
        assert (
            customUser.succeed("systemctl show -p User --value orca-server-custom.service").strip()
            == "orca-user"
        )
        assert (
            customUser.succeed("systemctl show -p Group --value orca-server-custom.service").strip()
            == "orca-group"
        )
        # The profile still has to be in this instance's state directory, not
        # in the named user's home.
        env = customUser.succeed("systemctl show -p Environment --value orca-server-custom.service")
        assert "/var/lib/orca-server-custom/profile" in env, env
  '';
}
