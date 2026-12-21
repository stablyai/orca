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


## Stable local signing (no Keychain prompt after rebuilds)

An ad-hoc signature changes with every build, so macOS treats each build as a new app and asks again for access to "Quibo Safe Storage". While that prompt waits, the main process blocks and the CLI times out. Run once per Mac:

    scripts/quibo/setup-local-signing.sh

It creates a self-signed "Quibo Local Signing" identity in the login keychain. `build-local-mac.sh` uses it automatically (or the identity in `QUIBO_SIGN_IDENTITY`). The first launch of a build signed this way asks once; choose Always Allow, and later rebuilds keep that access.
