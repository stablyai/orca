# Build a macOS .dmg and .zip

Unsigned: ad-hoc signed only, not notarized, no Apple account and no Keychain access.

## Prerequisites

The ones in [LOCAL-INSTALL.md](LOCAL-INSTALL.md#1-prerequisites), plus Rust stable with `cargo` on `PATH` ([rustup](https://rustup.rs)) for the terminal host.

## Build

From the repository root:

```sh
scripts/build-local-mac.sh --package
```

It installs dependencies, builds for this Mac's processor and does not launch or install the app. `--dry-run` prints the commands.

## Output

In `dist/`:

- `orca-macos-arm64.dmg`
- `Quibo-<version>-arm64-mac.zip`
- `mac-arm64/Quibo.app`

Intel Macs produce the `x64` equivalents.

macOS may block a copy downloaded onto another Mac; see the "damaged" note in [LOCAL-INSTALL.md](LOCAL-INSTALL.md).
