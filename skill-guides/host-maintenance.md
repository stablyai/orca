---
name: host-maintenance
description: >-
  Keep the machine Orca runs on healthy: raise the worker memory limits for a
  while, install pending package updates, and report memory, disk and failed
  units. Use when a build or test run is squeezed by the memory limits, when
  the user asks to update the machine, or before blaming code for a failure
  that looks like the host. `ORCA` below is a placeholder for the Orca
  executable found through this skill's discovery stub.
---

# Host maintenance

`ORCA host ...` covers the machine Orca runs on. The privileged steps go through a reviewed root entry, so nothing here needs a sudo line, a password or a hand-written `systemctl` call. Work on the machine the CLI reaches: a session on a remote host maintains that host.

## Look before you change anything

- `ORCA host mem --json` shows the memory lease: phase, current and baseline limits, time left, cooldown, and whether the restore timer is armed.
- `ORCA host doctor --json` shows available memory, free space on `/`, failed units, a pending reboot and the lease. It exits 1 on a real problem, so branch on the exit code rather than scraping text.
- `ORCA host update --check` refreshes package lists and prints how many updates are waiting, installing nothing.

Quote the numbers you acted on in your final message.

## Raising memory

The worker cgroup has a hard ceiling. A build dies with an allocation failure or the OOM killer long before the host is full, so a memory-shaped failure is usually the cgroup, not the code.

- `ORCA host mem burst` raises the limits by 4 GiB for 15 minutes and arms a restore timer. This is the right choice for a single heavy build or test run.
- `ORCA host mem hold --for 2h` or `ORCA host mem hold --until 07:00` does the same raise for as long as you name, up to 24 hours. Use `--until` when the reason has an end, `--for` when only the length is known.
- `ORCA host mem revert` ends the lease now and puts the previous limits back. The cooldown that follows refuses an immediate new lease.

Read the answer instead of assuming the raise landed. The lease is bounded by the cgroup and by a 12 GiB host reserve, so the effective limits can be lower than asked. A phase of `waiting_for` means the hard limit returns only once the process drains; do not restart the build against it. A `waiting_for` or `drift` line is information for you, not something to correct by hand.

## Updates

- Run `ORCA host update --check` first and say how many packages are waiting.
- `ORCA host update` installs them; configuration conflicts keep the packaged file. It takes minutes on a large update, so start it early and report rather than polling.
- The command reports a pending reboot and the packages that asked for it, but never reboots, because a reboot ends the session. Say that a reboot is still owed.
- A failed unit or a pending reboot from before your run is not yours to fix unless asked. Report it and move on.

## What not to do

- Do not run `apt-get`, `systemctl set-property`, `systemd-run` or `sudoers` edits by hand when a command here covers it; a hand edit drifts from the lease bookkeeping.
- Do not raise memory "just in case" before measuring. A burst with no pressure on the box only shortens what the next run can take.
- Do not restart the worker service to reclaim memory while a lease is open; the lease is bound to the cgroup.
- Do not claim a package update finished because the command started. Wait for the exit code.

## When it refuses

- `a lease is already open` or a cooldown line: report the remaining time, then either wait or ask the user whether the current lease should be reverted early.
- A `sudo` refusal or exit 127: the entry is missing on this host. Report it; do not fall back to raw apt calls.
- Effective limits below the request: the host reserve bound the raise. Tell the user the number actually applied and what would have to drain to get more.
- A hold with a bad `--for` or `--until` exits 2 without touching the host. Fix the argument and rerun; the file was cleaned up.
