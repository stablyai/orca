# Daemon from the running AppImage's own copy, proof in the real app. Written 2 January, before any run

Two builds per chip, 1.4.900 and 1.4.901 each: `base` (main at f02ce2b8e286) and `fix` (that commit plus the change). x64 and arm64 are judged apart. Node daemon.

One round: 1.4.900 open with its copy unpacked. Then the AppImage is **replaced** by 1.4.901, **moved** to another folder, or **deleted**. Then the daemon ends: **killed** (SIGKILL), or
**button** (the call behind Restart daemon). The next daemon starts, 5 terminals are opened, one counts up. Then:

1. app closed; all unused copies made to look old, so that only real protection keeps them; file pages taken from the daemon and the page cache dropped
2. app opened again: the new file, the moved file, or for deleted the same version put back in the old place; a new terminal is opened
3. app closed, the same again with age and memory
4. update to a fresh file of 1.4.901, app opened

3 rounds of each of the 6 pairs, 18 per build and chip.

**fix passes** when in every round: the daemon and its helper run from a copy on disk, not from a mount, right after the harm; the 5 shells of then are there after 1, 2, 3 and 4; the counter goes on;
a new terminal works after 2; and the file the daemon runs from still exists each time, with its helper beside it.
**base must fail**: terminals lost in at least 5 of 6 rounds of replaced, of moved and of deleted. A harm that main survives more often proves nothing, and is said so.
A round that breaks before the harm is not counted, is listed and is repeated; more than 3 of those per build and chip and there is no answer.

Shown, not judged: one round per build with a cache that can't be written, so that the app never had a copy. Expected the same on both: window's mount, terminals lost.
One short trial (one round of replaced and killed per build, x64, not counted) may come first. No limit changes after that.

Added 2 January after the first trial (53320674741, replaced and killed only) and before any counted run: a second trial, also not counted, one round of each of the 6 pairs and the one without a copy, both chips. The rest of the driver had never run. No limit changes.

Third trial, not counted, after the counted run had started: the fix rebased on main with the new registration lock (#103953), one round of each of the 6 pairs, the one without a copy, and one more: the first app is killed while it unpacks, so that the next one has to clear the dead lock, then replaced and killed. Fix build only, both chips. Expected: all kept, except without a copy.

Added 2 January, before the repeat of the counted run: the new path no longer blocks the app (its file checks are asynchronous), and the fix sits on main with #103953 (827435bd2abd, same code as build 53330338759). So the fix build is counted again: 3 rounds of each of the 6 pairs, 18 per chip, same driver, same judge, same pass rule, no limit changed. Both chips must pass.
The base is not run again: the 18 rounds per chip of 53323696638 stay the comparison. That base lacks #103953, and the PR says so. After the rounds: blocking time again (lab/sync.sh), which must show 0 synchronous file calls on the new path.
