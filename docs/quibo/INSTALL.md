# Install Quibo on a Mac mini and a MacBook

The **Mac mini** runs the engine (the service that stores tickets) and the agents. The **MacBook**
runs the Quibo app and is **direct only**: it creates, approves, launches and watches tickets, but
never runs one.

"Direct only" is not a setting with that name. It means the engine's **Run agents** switch is **off**
for that computer. New computers start with it off.

After installing, read the [Control room guide](CONTROL-ROOM.md) to learn the main window. Some steps
below use the older factory panel (**Org > Machines**, **+ New ticket**, **Launch**, **Watch**), which the
control room does not show. The guide gives the commands to use instead for tickets.

Run commands in Terminal. Replace anything in capitals or `100.x.y.z` with your own value.

## Never verified

Treat this guide as a first try on real machines.

- The packaged app has never been launched.
- The `.dmg` has never been mounted.
- The app is not notarized by Apple.
- No SSH connection was made and **Watch** was never tried between two Macs.
- The engine over Tailscale with two real computers was not tried.
- The app's factory settings were not tried against a real engine.
- From [Engine setup](ENGINE-SETUP.md): the default label in a real home folder, start after logout
  or reboot, the `orca` runner under launchd (including finding your agents on `PATH`), log rotation
  over time, a central database, and upgrading.

## Part 1: the Mac mini

### 1.1 Prepare

- Install the tools in [Local install](LOCAL-INSTALL.md#1-one-time-setup).
- Install and start PostgreSQL (tested with 17).
- Install Tailscale on both Macs and sign in to the same network.
- Install your coding agent on the mini and sign in to it.
- Install the Quibo app on the mini too (same steps as [Part 2](#part-2-the-macbook), up to opening
  it). The engine starts agents through it, so it must stay running and `which orca` must print a path.

```sh
git clone https://github.com/omarjesusperezortiz/quibo.git
cd quibo
pnpm install
pnpm --filter '@quibo/engine...' build
```

Keep this folder. The service runs from it. If you move it or change Node, install the service again.

### 1.2 Create the database

Open `psql` as your PostgreSQL administrator, then:

```sql
create role quibo login createrole password 'PASSWORD';
create database quibo owner quibo;
```

Do not name the database `factory`.

### 1.3 Install the service

Find the mini's Tailscale address with `tailscale ip -4`, or in the Tailscale menu. The MacBook can
only reach the engine on that address. From the `quibo` folder:

```sh
QUIBO_ENGINE_DSN=postgres://quibo:PASSWORD@127.0.0.1:5432/quibo \
QUIBO_ENGINE_HOST=100.x.y.z \
node src/packages/quibo-engine/dist/service/main.js install
```

It prints `Installed. Run agents is off.` Wait a few seconds, then check:

```sh
node src/packages/quibo-engine/dist/service/main.js status
```

| `status` says                        | Meaning                                        |
| ------------------------------------ | ---------------------------------------------- |
| `Running, logs in ...`               | Good.                                          |
| `Installed but not running, see ...` | Read `~/Library/Logs/Quibo Engine/engine.log`. |
| `Not installed`                      | Run the install command again.                 |

The settings, including the database password and a token, are saved in
`~/Library/Application Support/Quibo Engine/engine.env`.

To remove the service (the database, settings and log are kept):

```sh
node src/packages/quibo-engine/dist/service/main.js uninstall
```

### 1.4 Set up the command line

A **token** is a password for one computer. Copy the mini's token into its own file:

```sh
(umask 077; sed -n 's/^QUIBO_ENGINE_TOKEN=//p' "$HOME/Library/Application Support/Quibo Engine/engine.env" > ~/.quibo-engine-token)
export QUIBO_ENGINE_URL=http://100.x.y.z:7741
export QUIBO_ENGINE_TOKEN_FILE="$HOME/.quibo-engine-token"
alias quibo-engine="node $PWD/src/packages/quibo-engine/dist/cli/main.js"
quibo-engine machines
```

The last command lists the mini with `run-agents off`. Note its name. The `export` and `alias` lines
last only for this Terminal window.

### 1.5 Add a project and the MacBook

Use a throwaway (sandbox) repository for your first test. Add it to the Quibo app on the mini, then
give the engine the same folder path:

```sh
quibo-engine project add "Sandbox" --repo /Users/YOU/path/to/sandbox
quibo-engine machine add MacBook
(umask 077; quibo-engine token issue MacBook > ~/macbook-engine-token)
```

For a folder that is not a Git repository, use `--folder` instead of `--repo`.

Move `~/macbook-engine-token` to the MacBook with AirDrop, then delete it from the mini. Anyone with
this file can act as you, so never paste it into a chat or commit it.

## Part 2: the MacBook

### 2.1 Build the app

Build on the MacBook or on the mini. You need everything in
[Local install](LOCAL-INSTALL.md#1-one-time-setup), including Rust (`cargo --version` must work). From
the `quibo` folder:

```sh
scripts/build-local-mac.sh --package
```

On an Apple silicon Mac the results are in `dist/`:

- `orca-macos-arm64.dmg`
- `Quibo-VERSION-arm64-mac.zip`

See [Build for macOS](BUILD-MAC.md) for details.

### 2.2 Install and open it

**Quibo shares its data with Orca.** If Orca is on this Mac,
[back up its data](LOCAL-INSTALL.md#3-back-up-then-install) first and do not run both at once.

1. Open the `.dmg` and drag **Quibo** to **Applications**. Or unzip the `.zip` and move `Quibo.app`
   there.
2. Open Quibo. macOS will probably block it, because it is not notarized.
3. Open **System Settings > Privacy & Security** and click **Open Anyway**.
4. If macOS says the app is "damaged", remove the download mark, then open it again. Do this only for
   an app you built yourself:

```sh
xattr -cr /Applications/Quibo.app
```

### 2.3 Connect to the mini

1. Save the token file as `~/.quibo-engine-token`, then run `chmod 600 ~/.quibo-engine-token`.
2. In Quibo, open the **Quibo Factory** plugin settings.
3. Set **Engine URL** to `http://100.x.y.z:7741` (the mini's Tailscale address).
4. Set **Engine token file** to the full path, such as `/Users/YOU/.quibo-engine-token`.
5. Press `Cmd+J` and run **Quibo Factory Layout** to show the factory panel.
6. Open **Org > Machines**. Check that **Run agents** is **off** for the MacBook. That is direct only.

### 2.4 Set up Watch

**Watch** shows the terminal of a run on the mini. It uses SSH. Follow
[Watch a remote run](REMOTE-RUNNERS.md). In short:

1. On the mini, turn on **System Settings > General > Sharing > Remote Login**.
2. In Quibo on the MacBook, add the mini under **Settings > SSH Hosts** and press **Test**.
3. Add the sandbox project on that host, using the same path as in step 1.5.

## Part 3: acceptance test (Q-158)

Goal: a ticket launched from the MacBook runs on the mini, is watched in a tab, and finishes with the
MacBook app closed. Use a **new, empty engine database** and a **sandbox repository** only.

- [ ] On the mini, the service installs and `status` says `Running`.
- [ ] The MacBook connects over Tailscale and the factory panel loads without an error.
- [ ] **Org > Machines** shows both computers with **Run agents** off.
- [ ] You issued the MacBook token (step 1.5) before the next item.
- [ ] You turn Run agents on for the mini by hand. On the mini:
      `quibo-engine run-agents on MINI-NAME --yes`. From now on the mini's token cannot approve or
      change computers. Do that from the MacBook.
- [ ] The MacBook still shows **Run agents** off.
- [ ] On the MacBook, create a ticket with **+ New ticket** in the sandbox project.
- [ ] Open the ticket and press **Launch**.
- [ ] The run starts on the mini, not on the MacBook.
- [ ] **Watch** opens a tab headed **Running on Mac mini**. Typing reaches the agent.
- [ ] Quit Quibo on the MacBook. Leave the mini running.
- [ ] The ticket finishes on the mini.
- [ ] Open Quibo on the MacBook again. The ticket shows the finished state.
- [ ] Extra: restart the mini, log in, and check `status` says `Running`.

For each item that fails, note what you did, what you saw, and the last lines of the engine log.
Check that the notes hold no token or password before you share them.

To stop the mini from taking tickets, run `quibo-engine run-agents off MINI-NAME` from the MacBook.
The mini's own token is refused while it runs agents. Once no run is
active, the engine writes a **new** token to `engine.env` and to the copy of step 1.4. A copy with
another name is not updated: repeat the first line of step 1.4 for it.

To take a computer you no longer use out of the organisation, run
`quibo-engine machine remove NAME` from another computer. Its token stops working and it leaves every
list; its history stays. If its engine starts again, it registers as a new computer, so for a lost
one also remove its owner's login or uninstall the engine.

For other problems, see [Common errors](ENGINE-SETUP.md#common-errors).

## Updating

A release is a build of `main` that the Mac mini publishes to
[GitHub](https://github.com/omarjesusperezortiz/quibo/releases). Each one is tagged
`vVERSION-local.TIME.COMMIT`, such as `v1.4.214-local.1797772669684.15ef59b748d3`. `TIME` is when the
build started, so a later build always counts as newer, even from the same commit.

Both Macs need the GitHub CLI, signed in once: `brew install gh`, then `gh auth login`.

### Publish a release (Mac mini)

Build in a **second clone**, used only for releases. The engine runs from the `quibo` folder, so
pulling or building there would change the running engine without a database backup.

```sh
git clone https://github.com/omarjesusperezortiz/quibo.git ~/quibo-release   # first time only
~/quibo-release/scripts/quibo-release.sh
```

The script updates that clone to the newest `main`, builds the app and publishes the release. It takes
a long time. Add `--if-new` to skip when the latest release already has this commit, or `--dry-run`
to see the steps without building or publishing.

Optional, and off unless you turn it on: run it every night at 03:00, only when `main` changed.

```sh
~/quibo-release/scripts/quibo-release.sh --install-nightly    # on
~/quibo-release/scripts/quibo-release.sh --uninstall-nightly  # off
```

The log is `~/Library/Logs/Quibo/release-nightly.log`. The mini must be awake and you must be logged
in. Run the install command again after you change your Node or Homebrew setup.

### Update the app (MacBook)

You need this repository on the MacBook for the script (`git pull` to get a newer script):

```sh
scripts/quibo-update.sh
```

It prints the installed and latest versions and does nothing when they match. Otherwise it downloads
the release, checks it, quits Quibo, replaces `/Applications/Quibo.app`, runs `xattr -cr` and opens
it. The old app is removed only after the new one is in place. `--dry-run` only compares versions.

The app is not notarized. If macOS blocks it, use **Open Anyway** as in step 2.2.

Quitting Quibo can leave its terminal sessions running in the background. If terminals act oddly after
an update, close them or restart the MacBook.

### Update the engine (Mac mini)

Do this when no run is active: the restart stops live agent runs, and the engine queues them again.
From the `quibo` folder (the one the service runs from), with a clean `main`:

```sh
scripts/quibo-engine-update.sh
```

If that folder is on another branch, because `main` is checked out in another worktree, name the branch:

```sh
scripts/quibo-engine-update.sh --branch orcad-run
```

The target is still `origin/main`, and the branch is fast-forwarded to it, so it must have no commits of
its own. The printed rollback command names the same branch.

Add `--dry-run` first to see what would change. What it does, and how to go back, is in
[Update the service](ENGINE-SETUP.md#update-the-service).

Do not use `service/main.js install` to update: it turns **Run agents** off.
