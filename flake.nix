{
  description = "Nix flake for Orca, the agentic development environment: the package, a NixOS module for its headless runtime server, and the desktop app.";

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-unstable";
  };

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      eachSystem = nixpkgs.lib.genAttrs systems;

      pkgsFor = eachSystem (system: nixpkgs.legacyPackages.${system});

      overlay = import ./packages/orca/overlay.nix;

      packageFor = eachSystem (system: (pkgsFor.${system}.extend overlay).orca-ide);

      # Release tracking: one command resolves the latest stable release and
      # rewrites the pin. Apps are evaluated, not built, by flake check, so
      # the updater costs check nothing.
      updateFor = eachSystem (
        system: pkgsFor.${system}.callPackage ./packages/orca/update/update-orca.nix { }
      );

      # The package set the module's package option resolves against, and the
      # one the VM test's hosts boot with: the overlay has to reach both.
      pkgsWithOrca = eachSystem (
        system:
        import nixpkgs {
          inherit system;
          overlays = [ overlay ];
        }
      );

      # nixpkgs wires its own nixosTests through testing-python.nix; an
      # out-of-tree test is wired the same way. This is the test
      # configuration, whose `.test` runs the VMs as its build.
      vmTestFor = eachSystem (
        system:
        let
          testing = import "${nixpkgs}/nixos/lib/testing-python.nix" {
            inherit system;
            pkgs = pkgsWithOrca.${system};
          };
        in
        (testing.evalTest {
          imports = [
            ./nixos/tests/orca.nix
            # The module's package option defaults to `pkgs.orca-ide`, so the
            # hosts must run this flake's overlaid package set.
            { node.pkgs = pkgsWithOrca.${system}; }
          ];
        }).config.result
      );

      # Evaluating the module inside a VM configuration has to succeed: a
      # broken option surface fails here, at check time, rather than on
      # someone's boot.
      moduleEvaluatesFor = eachSystem (
        system:
        nixpkgs.lib.nixosSystem {
          inherit system;
          modules = [
            ./modules/orca.nix
            (nixpkgs + "/nixos/modules/virtualisation/qemu-vm.nix")
            {
              # A stated stateVersion keeps the check's evaluation quiet.
              system.stateVersion = nixpkgs.lib.trivial.release;
              services.orca-server.servers.default.enable = true;
              nixpkgs.overlays = [ overlay ];
            }
          ];
        }
      );
    in
    {
      packages = eachSystem (system: {
        default = packageFor.${system};
        orca = packageFor.${system};
        orca-ide = packageFor.${system};
      });

      nixosModules = {
        default = ./modules/orca.nix;
        orca = ./modules/orca.nix;
      };

      overlays.default = overlay;

      # The VM test is deliberately not here: it boots two VMs and takes
      # minutes, so it runs on demand from legacyPackages.
      checks = eachSystem (system: {
        # Evaluation is the assertion: a broken option surface — a typo'd
        # default, a mis-typed option, a unit that stops deriving — fails
        # `nix flake check`'s evaluation, not a booting host. `seq` forces
        # that evaluation without putting the VM system's closure in the
        # check's build inputs, so the check itself stays an echo.
        module = builtins.seq moduleEvaluatesFor.${system}.config.system.build.toplevel.drvPath (
          pkgsFor.${system}.runCommandLocal "orca-module-eval" { } ''
            echo 'orca module evaluates' > $out
          ''
        );
      });

      apps = eachSystem (system: {
        update-orca = {
          type = "app";
          meta.description = "Resolves the latest Orca release and rewrites packages/orca/hashes.json.";
          program = "${updateFor.${system}}/bin/update-orca";
        };
      });

      # The VM test runs as its derivation's build — how nixpkgs runs its own
      # nixosTests. It lives here, not in `apps`, because `nix flake check`
      # builds app derivations, and this one boots two VMs: every check would
      # rebuild their closures. Run it with `nix build -L .#orcaVmTest`.
      legacyPackages = eachSystem (system: {
        orcaVmTest = vmTestFor.${system}.test;
      });

      lib = {
        maintainers = {
          gerrydoro = {
            email = "gerrydoro97@gmail.com";
            github = "gerrydoro";
            githubId = 10131418;
            name = "Gerardo Doro";
          };
        };
      };
    };
}
