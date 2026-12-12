{
  writeShellApplication,
  curl,
  jq,
  nix,
}:

# `nix run .#update-orca`: resolve the latest stable Orca release, prefetch
# both deb hashes, and rewrite packages/orca/hashes.json. This module owns
# release tracking and nothing else — the v1.4.255 floor assertion in
# package.nix guards old pins, and `nix flake check` proves a new pin builds.
#
# The pinned file is baked in to read the current version without a checkout;
# the write targets the working copy, located by walking up from where the
# command was invoked, because store paths are read-only.
writeShellApplication {
  name = "update-orca";
  runtimeInputs = [
    curl
    jq
    nix
  ];
  text = ''
        set -euo pipefail

        repo=stablyai/orca
        hashes_file=${../hashes.json}

        tag=$(curl -fsSL "https://api.github.com/repos/$repo/releases/latest" | jq -er '.tag_name')
        version=''${tag#v}

        current=$(jq -r '.version' "$hashes_file")
        if [ "$version" = "$current" ]; then
          echo "update-orca: already pinned at $version"
          exit 0
        fi

        # The working copy: walk up from the invocation directory, so the command
        # works from anywhere inside the checkout.
        target=""
        dir=$(pwd)
        while [ "$dir" != "/" ]; do
          if [ -f "$dir/packages/orca/hashes.json" ]; then
            target="$dir/packages/orca/hashes.json"
            break
          fi
          dir=$(dirname "$dir")
        done
        if [ -z "$target" ]; then
          echo "update-orca: no packages/orca/hashes.json above $(pwd); run from a checkout" >&2
          exit 1
        fi

        echo "update-orca: $current -> $version"

        # prefetch-file both verifies the download and prints the SRI hash
        # directly; the deb naming is per arch.
        sri() {
          nix store prefetch-file --json --hash-type sha256 \
            "https://github.com/$repo/releases/download/$tag/orca-ide_$version$1" | jq -r .hash
        }

        x86_64=$(sri "_amd64.deb")
        aarch64=$(sri "_arm64.deb")

        # Write atomically, so an interrupted run leaves the old pin intact.
        tmp="$target.tmp"
        cat > "$tmp" <<EOF
    {
      "version": "$version",
      "hashes": {
        "x86_64-linux": "$x86_64",
        "aarch64-linux": "$aarch64"
      }
    }
    EOF
        mv "$tmp" "$target"

        echo "update-orca: rewrote $target — run nix flake check, then commit"
  '';
}
