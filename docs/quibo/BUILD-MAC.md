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

## Stable local signing (no Keychain prompt after rebuilds, works over SSH)

An ad-hoc signature changes with every build, so macOS treats each build as a new app and asks again for access to "Quibo Safe Storage". While that prompt waits, the main process blocks and the CLI times out. Run once per Mac (works over SSH too):

    scripts/quibo/setup-local-signing.sh

It creates a dedicated keychain (`~/Library/Keychains/quibo-signing.keychain-db`) with a random password stored in `~/.quibo-signing-keychain-pass` (mode `0600`), imports a self-signed `"Quibo Local Signing"` code-signing identity, and sets the key partition list (`apple-tool:,apple:,codesign:`) so `codesign` can sign non-interactively over SSH without `errSecInternalComponent`.

`build-local-mac.sh` unlocks that keychain automatically and passes `--keychain` to `codesign` (or uses `QUIBO_SIGN_IDENTITY` / `QUIBO_SIGN_KEYCHAIN` / `QUIBO_SIGN_KEYCHAIN_PASS_FILE` if overridden).

Note: switching from an ad-hoc-signed build to a build signed with `"Quibo Local Signing"` triggers **one** final Keychain prompt on the next install; click **Always Allow** once, and subsequent rebuilds signed with the same identity will stop prompting.
