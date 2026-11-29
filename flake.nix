{
  description = "Orca dev environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};
      # pnpm 12 is in nixpkgs; pin the exact version Orca declares in packageManager.
      pnpm = pkgs.pnpm_10.override { nodejs = pkgs.nodejs_24; };
    in
    {
      devShells.${system}.default = pkgs.mkShell {
        packages = [
          pkgs.nodejs_24
          pnpm
          pkgs.bun # bun 1.x; exact pin not critical for dev
          pkgs.python3
          pkgs.gcc
          pkgs.gnumake
          # Electron runtime deps (node-pty native compile + AppImage tooling)
          pkgs.libsecret
          pkgs.libxrandr
          pkgs.libGL
          pkgs.nss
          pkgs.nspr
          pkgs.alsa-lib
          pkgs.xvfb-run
        ];

        shellHook = ''
          echo "node $(node --version) | pnpm $(pnpm --version) | bun $(bun --version)"
          export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
        '';
      };
    };
}
