# L12 live runbook

Runs R1–R4 of TRACKER L12 against dev Sandbox Control. Rehearse first, with no network:
`pnpm exec vitest run config/scripts/cloud-bots/l12-delegation/`.

## Before

- The L12 prerequisites P1–P6 hold, including dev SC deployed with `BOT_WORKERS_ADMISSION=on`.
- The delegating account is the one decided for P4. The driver takes it as `--account <org id>` and checks every delegation's local row against it. It stores no name or email.
- `--clone` is the host's clone of `stablyai/orca-bots-scratch` (GitHub id 1467299158) with a pushed base. `--repo` is the selector that resolves to that clone on the host under test. For R2, the paired orcad runs on this machine, so the clone path is shared.
- The operator's `gh` is signed in; the driver uses it to read the repository's name and id.

## Run

```
L12_LIVE_GO=1 pnpm exec tsx config/scripts/cloud-bots/l12-delegation/l12-live.ts run \
  --runs R1,R3,R4 --host desktop --account <org id> --orca <orca CLI of the build under test> \
  --from <coordinator terminal handle> --repo <selector> --clone <scratch clone> \
  --db <host's orchestration.db> --sc-url https://orca-sandbox-control-dev.lovecast.workers.dev \
  --sc-token-cmd '<prints the account's sandbox token>' \
  --host-stop-cmd '<quits the host>' --host-start-cmd '<starts it again>' --out <evidence dir>
```

For R2, use `--runs R2 --host orcad --environment <paired orcad name>` and orcad's database.

The run refuses to start when any of these fails:

- `L12_LIVE_GO=1` is set.
- `L12_SCRATCH_REPO` and `L12_SCRATCH_REPO_ID`, if set, name the pinned repository and id.
- The clone's origin is the pinned repository, and `--repo` resolves to the clone.
- GitHub reports the pinned name and id.
- The SC URL is dev or staging.

These checks run before the first worker-start, so an unpinned `--repo` starts nothing. Scratch refs an earlier run left are only listed, never deleted automatically. The shell commands are trusted operator input.

Each run's evidence file is rewritten after every step, so an interrupted run still records its attempts and R3/R4 scratch refs (a local branch plus a fake tracking ref).

Each run writes one redacted JSON file to `--out`: its checks, receipts, SC GET snapshots, local rows, attempt ids, pushed branches and scratch refs. The exit code is 1 when any check fails.

## Teardown

After the evidence has been captured and copied into TRACKER L12, delete what the runs made:

```
L12_LIVE_GO=1 pnpm exec tsx config/scripts/cloud-bots/l12-delegation/l12-live.ts cleanup-branches \
  --clone <scratch clone> --evidence <out>/R1-*.json <out>/R2-*.json <out>/R3-*.json <out>/R4-*.json --out <evidence dir>
```

- Without `--apply` this is a dry run: it lists the branches it would delete. Rerun with `--apply` to delete them.
- It deletes only what the given evidence files record: `orca/delegation/<attempt>` on origin for each attempt id, and the run's own `l12-*` scratch refs in the clone. Each goes by its exact ref. It never scans by prefix, and never touches `main` or any other ref.
- To clear leftovers from an interrupted run, pass that run's evidence file.
- Each pass writes a `cleanup-*.json` record (planned, present and deleted) to `--out`. Record it with the evidence.
