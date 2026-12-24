# Arch Linux pacman repository

This directory builds Orca's **official pacman repository**: native Arch binary packages
(`.pkg.tar.zst`, the Arch equivalent of a `.deb`) plus a signed pacman repo database, published on
GitHub Releases. It is not an AUR package and is not submitted to the AUR.

- `PKGBUILD`: the source-of-truth recipe. It repackages the stable upstream `.deb` release asset
  into `orca-ide`; nothing is compiled.
- `build.sh`: renders the PKGBUILD for one release (pkgver, checksums), runs `makepkg` per
  architecture, and builds the repo database with `repo-add`.
- `.github/workflows/arch-repo-publish.yml`: validates changes here on pull requests and publishes
  a release on manual dispatch.

## Published layout

`repo-add` keys entries by package name, so one database cannot hold both the x86_64 and the
aarch64 `orca-ide`. Each architecture therefore gets its own GitHub release, both marked as
prereleases (and never "latest") so they cannot become the app's latest release:

- `arch-repo-x86_64`: `orca.db`, `orca.db.sig`, `orca.files`, `orca.files.sig`,
  `orca-ide-<ver>-<rel>-x86_64.pkg.tar.zst`, its `.sig`, `orca-arch-key.asc`, `VERSION`
- `arch-repo-aarch64`: the same, with `orca-ide-<ver>-<rel>-aarch64.pkg.tar.zst` and its `.sig`

`orca.db` and `orca.files` are real copies, not symlinks, because release assets cannot be
symlinks. Each publish uploads the new package, then the database, and only then prunes the old
package, so the published database never points at a missing file. Users point pacman at both with
one line:

```
[orca]
SigLevel = PackageRequired DatabaseRequired TrustedOnly
Server = https://github.com/stablyai/orca/releases/download/arch-repo-$arch
```

## Publishing

Run the **Arch Linux Repo Publish** workflow manually with a stable tag (`vX.Y.Z`) and a `pkgrel`
(default `1`). It needs the signing secret described below. It must be started from `main`, and the
tag must be a published release, not a draft or prerelease.

Published packages are never overwritten. If a package or `.sig` with the same name is already on
either release, or if the new version is not higher than the published `VERSION`, the run stops
before changing anything. To rebuild a version, or to retry after a run failed partway, start it
again with a higher `pkgrel`.

If the database upload fails, the workflow restores the previous database, signatures, public key
and `VERSION`, and exits with an error. Publishes run one at a time.

If a release has a database but no `VERSION`, the run also stops. Upload a `VERSION` file holding the
published `<pkgver>-<pkgrel>` (for example `1.4.321-1`), then start it again.

### Known limits

- GitHub cannot replace several release assets atomically. A `pacman -Sy` during the database upload
  can see a missing file or a signature mismatch; it works again once the upload finishes. If the
  runner dies during the upload, the automatic restore does not run: publish again with a higher
  `pkgrel`.
- The previous package is deleted after each publish. A client with the old database gets a 404 for
  it until it refreshes with `pacman -Syu`.

## Updates

Orca's own updater treats this package as externally managed (`isExternallyManagedLinuxInstall` in
`src/main/updater/linux-package/linux-update-package-type.ts`), so updates come from pacman.

## Follow-ups after the first publish

- Add the Arch install steps (key import, `pacman.conf` entry, `pacman -Syu orca-ide`) and the key
  fingerprint to `docs/site/content/docs/install.mdx`. The releases they link to do not exist yet.
- Call the workflow from `release-cut.yml` after stable releases, as `homebrew-bump.yml` is.

## Building locally

On Arch, or in an `archlinux:base-devel` container, as a regular user (makepkg refuses root):

```
sudo pacman -S --needed base-devel pacman-contrib gnupg github-cli
```

`makepkg` and `repo-add` ship with pacman, and `fakeroot` with `base-devel`.

Unsigned smoke test, which downloads the release `.deb` files:

```
packaging/arch/build.sh 1.4.321 /tmp/orca-arch-out
```

Signed release build:

```
GPGKEY=<key-fingerprint> GNUPGHOME=<dir-with-secret-key> packaging/arch/build.sh 1.4.321 out
```

Set `ORCA_DEB_DIR=<dir>` to reuse already-downloaded `orca-ide_<ver>_{amd64,arm64}.deb` files,
`ARCHES=x86_64` to build one architecture, and `PKGREL=<n>` to set the package release. An x86_64
host builds the aarch64 package too, because the package only repackages a binary. `build.sh`
passes `CARCH` through a temporary `makepkg.conf` and unsets inherited makepkg environment
overrides so the target architecture is always honored, then checks the `arch` field in `.PKGINFO`.

## Signing key

The repository is signed with a dedicated CI key that has no passphrase. Its armored private half
lives only in the `ARCH_GPG_PRIVATE_KEY` secret, and the optional `ARCH_GPG_KEY_ID`
secret selects which key to use (short ID, long ID, or fingerprint). **Never commit the private
key.** The public half is published as `orca-arch-key.asc` on each repo release, and the fingerprint
appears in the release notes. If `ARCH_GPG_PRIVATE_KEY` is not set, the publish job logs that
signing is not configured and exits successfully without publishing.

Before adding the secret, create the `arch-repo-publish` environment in the repository settings,
restrict its deployment branches to `main`, and add required reviewers if wanted. Store both secrets
**in that environment**, not as repository secrets. Otherwise anyone with write access could run a
modified workflow from another branch and use the key.

Clients trust the key they imported, so changing it breaks updates for every existing user until
they import and locally sign the new one. Announce the new fingerprint before switching keys.

To create the key once:

```
gpg --batch --passphrase '' --quick-gen-key 'Orca Arch Repository <...>' ed25519 sign never
gpg --armor --export-secret-keys <fingerprint>   # paste into ARCH_GPG_PRIVATE_KEY
```
