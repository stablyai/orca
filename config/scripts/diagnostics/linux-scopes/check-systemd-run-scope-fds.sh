#!/usr/bin/env bash
# Proves that `systemd-run --user --scope --slice=<slice>` (the launch Orca uses for terminals and
# provider owners on Linux) keeps the launched pid, inherited fds 3-7, and literal `${VAR}` args.
# Run as the desktop user. Creates only a transient test slice/scope and a temp dir; both are removed on exit.
set -u

SLICE="orca_scopetest_$$.slice"
UNIT="orca_scopetest_$$_1.scope"
TMP="$(mktemp -d)"
FAILS=0
CHILD=""

pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*"; FAILS=$((FAILS + 1)); }

cleanup() {
  [ -n "$CHILD" ] && kill "$CHILD" 2>/dev/null && wait "$CHILD" 2>/dev/null
  systemctl --user stop "$UNIT" "$SLICE" >/dev/null 2>&1
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "systemd: $(systemd-run --version | head -n1)"
[ -f /sys/fs/cgroup/cgroup.controllers ] && pass "cgroup v2" || fail "cgroup v2 not mounted"

EXPAND_FLAG=()
if systemd-run --help 2>/dev/null | grep -q -- '--expand-environment='; then
  EXPAND_FLAG=(--expand-environment=no)
fi

# Same shape as Orca: user bus via XDG_RUNTIME_DIR, session bus address removed, env wrapper inside.
RUNTIME_DIR="/run/user/$(id -u)"
for fd in 3 4 5 6 7; do : >"$TMP/fd$fd"; done
(
  exec env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    systemd-run --user --scope --quiet --collect "${EXPAND_FLAG[@]}" --slice="$SLICE" --unit="$UNIT" -- \
    env ORCA_SCOPE_TEST=1 /bin/sh -c '
      echo $$ >"$0/pid"
      printf "%s" "$1" >"$0/arg"
      for fd in 3 4 5 6 7; do echo "written-by-$$" >&$fd || exit 9; done
      exec sleep 30' "$TMP" '${HOME}'
) 3>>"$TMP/fd3" 4>>"$TMP/fd4" 5>>"$TMP/fd5" 6>>"$TMP/fd6" 7>>"$TMP/fd7" &
CHILD=$!

for _ in $(seq 1 50); do [ -s "$TMP/fd7" ] && break; sleep 0.1; done
INNER="$(cat "$TMP/pid" 2>/dev/null || echo none)"
ARG_SEEN="$(cat "$TMP/arg" 2>/dev/null || echo none)"
echo "spawned pid=$CHILD  pid inside scope=$INNER  arg=$ARG_SEEN"
[ "$INNER" = "$CHILD" ] && pass "pid kept through systemd-run and env exec" ||
  fail "pid changed ($CHILD -> $INNER)"
[ "$ARG_SEEN" = '${HOME}' ] && pass "literal \${HOME} preserved in argv" ||
  fail "argv was expanded ($ARG_SEEN)"

if [ -d "/proc/$CHILD" ]; then
  echo "--- /proc/$CHILD/cgroup"
  cat "/proc/$CHILD/cgroup"
  grep -q "/$SLICE/$UNIT\$" "/proc/$CHILD/cgroup" && pass "process is in $SLICE/$UNIT" ||
    fail "process is not in $SLICE/$UNIT"
  echo "--- ls -l /proc/$CHILD/fd"
  ls -l "/proc/$CHILD/fd"
  for fd in 3 4 5 6 7; do
    target="$(readlink "/proc/$CHILD/fd/$fd" 2>/dev/null)"
    [ "$target" = "$TMP/fd$fd" ] && pass "fd $fd inherited ($target)" ||
      fail "fd $fd missing or wrong (${target:-absent})"
  done
else
  fail "process $CHILD exited early (systemd-run refused the scope?)"
fi
for fd in 3 4 5 6 7; do
  grep -q "written-by-$INNER" "$TMP/fd$fd" && pass "fd $fd writable from inside the scope" ||
    fail "fd $fd not written from inside the scope"
done

if [ "$FAILS" -eq 0 ]; then echo "RESULT: PASS"; else echo "RESULT: FAIL ($FAILS)"; fi
exit "$FAILS"
