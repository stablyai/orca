# Install, upgrade, and roll back Quibo locally

Build Quibo from source and install it on macOS (Apple Silicon) or Linux (Ubuntu 24.04+ or Debian 13+).

The first run downloads tools and dependencies and can take well over 5 minutes. Later rebuilds are faster. The build time has not been measured.

## Before you start: Quibo shares its data with Orca

The installed Quibo app stores its profile in a folder named `orca`, not `quibo`:

| What                              | macOS                                | Linux            |
| --------------------------------- | ------------------------------------ | ---------------- |
| App profile                       | `~/Library/Application Support/orca` | `~/.config/orca` |
| Keybindings, credentials and more | `~/.orca`                            | `~/.orca`        |

If you also use Orca, both apps read and write the same data. Back it up before you install, upgrade, or roll back, and do not run both at once. If `XDG_CONFIG_HOME` is set on Linux, the profile is `$XDG_CONFIG_HOME/orca`.

## 1. One-time setup

Install [Git](https://git-scm.com/), [Node.js 24](https://nodejs.org/), [pnpm](https://pnpm.io/installation) and [Bun](https://bun.sh/) (version in [`config/.bun-version`](../../config/.bun-version)).

On macOS, also run:

```sh
xcode-select --install
```

On Linux, also install the packages below and [Docker](https://docs.docker.com/engine/install/). Docker must be running while you build.

```sh
sudo apt-get update && sudo apt-get install -y build-essential python3 xvfb libgtk-3-0 libnss3 libgbm1 libasound2t64
```

Then get the code:

```sh
git clone https://github.com/omarjesusperezortiz/quibo.git
cd quibo
```

Run all the commands below from this folder.

## 2. Build

```sh
pnpm install --frozen-lockfile
pnpm -C mobile install --frozen-lockfile
```

**macOS**

```sh
pnpm build:unpack
```

The app is at `dist/mac-arm64/Quibo.app`. This builds for your Mac's processor only. Do not use `pnpm build:mac` here: it builds two processor types and needs extra setup.

**Linux**

```sh
pnpm build
pnpm ensure:electron-runtime
pnpm exec electron-builder --config config/electron-builder.config.cjs --linux deb
```

The package is at `dist/orca-ide_<version>_<arch>.deb`.

## 3. Back up, then install

First quit Quibo (and Orca). A normal quit leaves terminals and agents running in the background, so use **Quit Completely...** instead. This stops them and closes their tabs.

Make a backup folder. Keep this terminal open, because later commands use `$B`:

```sh
B=~/QuiboBackups/$(date +%Y%m%d-%H%M%S) && mkdir -p "$B"
```

**macOS**

```sh
# Save your data (skip a line if that folder does not exist yet)
ditto ~/Library/Application\ Support/orca "$B/profile"
ditto ~/.orca "$B/dot-orca"

# Keep the old app (skip on first install)
mv /Applications/Quibo.app "$B/Quibo.app"

# Install the new one
ditto dist/mac-arm64/Quibo.app /Applications/Quibo.app
```

Do not copy a new app on top of the old one. Move the old one away first, as above.

**Linux**

```sh
# Save your data (skip a line if that folder does not exist yet)
cp -a ~/.config/orca "$B/profile"
cp -a ~/.orca "$B/dot-orca"

# Keep a copy of the package, then install it
cp dist/orca-ide_*.deb "$B/"
sudo apt-get install --reinstall --allow-downgrades "$B"/orca-ide_*.deb
```

The package is named `orca-ide`, so it **replaces an installed Orca `.deb`**. Open Quibo from your applications menu.

If `dist/` holds more than one `.deb`, delete the old ones and build again, so that only the new one is installed.

## 4. Open an unsigned app on macOS

Your local build is not signed with an Apple Developer ID or notarized. An app built on your own Mac usually opens normally. If macOS blocks it (for example, after you copied it from another computer):

1. Try to open Quibo once, then close the warning.
2. Open **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**.

If macOS says the app is "damaged", remove the download flag. Only do this for a build you made yourself or fully trust:

```sh
xattr -dr com.apple.quarantine /Applications/Quibo.app
```

## Upgrade

```sh
git switch main
git pull
```

Then repeat [step 2](#2-build) and [step 3](#3-back-up-then-install). Note the commit you had before with `git rev-parse --short HEAD`, in case you need to rebuild it.

## Roll back

Quit Quibo completely. Pick the backup you want with `ls ~/QuiboBackups`, then set it:

```sh
B=~/QuiboBackups/<folder-name>
```

Restoring data replaces everything changed since that backup. Skip the data lines if you only want the old app back. A newer version may have changed the data format, so restore both if the old app misbehaves.

**macOS**

The backup folder holds the app that was installed _before_ that upgrade.

```sh
mv /Applications/Quibo.app "$B/Quibo-replaced.app"
ditto "$B/Quibo.app" /Applications/Quibo.app

# Restore data (the current data is kept, not deleted)
mv ~/Library/Application\ Support/orca "$B/profile-replaced"
ditto "$B/profile" ~/Library/Application\ Support/orca
mv ~/.orca "$B/dot-orca-replaced"
ditto "$B/dot-orca" ~/.orca
```

**Linux**

On Linux the `.deb` in a backup folder is the version installed _during_ that step. To go back, install the package from the **previous** backup folder:

```sh
sudo apt-get install --reinstall --allow-downgrades ~/QuiboBackups/<previous-folder>/orca-ide_*.deb
```

To restore data, use the folder made just before the upgrade you are undoing (`$B`):

```sh
mv ~/.config/orca "$B/profile-replaced"
cp -a "$B/profile" ~/.config/orca
mv ~/.orca "$B/dot-orca-replaced"
cp -a "$B/dot-orca" ~/.orca
```

No backup of the old app? Build it again from the old commit (`git switch --detach <commit>`, then steps 2 and 3).
