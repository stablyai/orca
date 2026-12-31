set -euo pipefail
sudo apt-get update -qq > "$RUNNER_TEMP/apt.log" 2>&1
sudo apt-get install -y --no-install-recommends gnome-keyring libsecret-tools xvfb xauth >> "$RUNNER_TEMP/apt.log" 2>&1
d=$(mktemp -d "$RUNNER_TEMP/test.XXXXXX")
env -i PATH="$PATH" LANG=C.UTF-8 HOME="$d" XDG_RUNTIME_DIR="$d/run" XDG_DATA_DIRS="$d/empty" TMPDIR="$d/tmp" bash <<'RUN'
set -eu
umask 077
mkdir "$XDG_RUNTIME_DIR" "$TMPDIR" "$XDG_DATA_DIRS"
echo '<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>' > "$HOME/bus.conf"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
dbus-daemon --config-file="$HOME/bus.conf" --address="$DBUS_SESSION_BUS_ADDRESS" --nofork --nopidfile &
bus=$!
trap 'if test -n "${key:-}"; then kill "$key" || :; fi; kill "$bus" || :; wait || :' EXIT
sleep 1
verify_owner(){ test "$(busctl --address="$DBUS_SESSION_BUS_ADDRESS" call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus GetConnectionUnixProcessID s "$1")" = "u $2"; }
verify_owner org.freedesktop.DBus "$bus"
export GNOME_KEYRING_CONTROL="$XDG_RUNTIME_DIR/keyring"
mkdir "$GNOME_KEYRING_CONTROL"
gnome-keyring-daemon --foreground --login --control-directory="$GNOME_KEYRING_CONTROL" < <(printf fixture) > "$HOME/key.log" 2>&1 &
key=$!
sleep 1
timeout 8 gnome-keyring-daemon --start --components=secrets --control-directory="$GNOME_KEYRING_CONTROL" > "$HOME/start.log"
sleep 1
verify_owner org.freedesktop.secrets "$key"
printf invented | timeout 8 secret-tool store --label=test purpose scheduled
test "$(timeout 8 secret-tool lookup purpose scheduled)" = invented
echo 'PASS sealed private bus and keyring'
timeout 180 xvfb-run -a node runner.cjs
RUN
