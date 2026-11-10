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

      packageFor = eachSystem (system: pkgsFor.${system}.callPackage ./packages/orca/package.nix { });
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

      # System-agnostic by design: a NixOS overlay is applied to the *target*
      # system's pkgs, and callPackage resolves the arch from final itself. The
      # deb publishes amd64 and arm64, so the same overlay serves x86_64 and
      # aarch64 hosts without the caller naming a system.
      overlays.default = final: prev: {
        # `orca` is already nixpkgs' GNOME Orca screen reader, so the overlay
        # spells the attribute after the deb's package name instead of
        # shadowing it. The module defaults to this attribute, so a
        # configuration that forgot the overlay fails at evaluation rather
        # than exec'ing a screen reader.
        orca-ide = final.callPackage ./packages/orca/package.nix { };
      };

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
