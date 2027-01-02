# Late-copy fix, proof with the app's own updater. Written 2 January, before any run

Two AppImages per chip, built from the fix (both commits), versions 1.4.900 and 1.4.901. The runner answers for github.com: the app finds, downloads and installs 1.4.901 with its own
updater, as from a real release. x64 and arm64 are judged apart. Node daemon, 5 terminals open, one click on Update in the app's own card.

**Fast rounds, at least 20 per chip.** Each one must have all of this:

1. 1.4.900 before, 1.4.901 after (version and file hash).
2. When the new app's process is first seen, its unpacked copy is there and no unpack runs after that.
3. 30 s later: no lock left, one daemon, running from that new copy.
4. The same 5 shells after the update and after closing and opening once more; the first answers a command.

**Slowed rounds, at least 4 per chip** (every 5th): the unpack is held still from 0.5 to 15.5 s. 1, 3 and 4 as above, and:

5. The old app is gone 7 to 12 s after the unpack began: the 8 s wait ran out and did not stop the update.
6. The copy was not there at the new app's first sight, so this start had to free the lock and unpack again.

One round that fails one point fails the chip. A round that breaks before the click is not counted and is listed; more than 3 of those and there is no answer.
Shown, not judged: seconds from the start of the unpack to the end of the old app.
One short trial of the driver (5 rounds, not counted) may come first. No limit changes after that.
