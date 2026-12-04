# HW-work coordinated deployment

This runbook is for a disposable Debian-compatible Linux host and desktop profile. Merging the code does not deploy it or make the **Update** button ready for live HW-work. Do not rehearse with production credentials, jobs, profiles, or release directories.

## Prerequisites

- A ready stable desktop release and a compatible `orca-ide` Debian package for the same exact version and host architecture. Verify the archive digest against trusted release metadata. The local `0.1.0+…` daemon build can exercise the protocol, but is not a stable update candidate.
- A trusted, root-owned driver at `/usr/local/libexec/orca-hw-work-fenced-deployment`. The driver is not included. It must implement `resolve`, `prepare`, `revalidate`, `verify`, and `fenced-cutover`; pin the artifact and incumbent process; close admission; and prove that workloads affected by restart have completed or will survive. The fixture workload gate covers only jobs enrolled in that gate.
- A dedicated update account and a pinned-host-key SSH alias `orca-hw-work-update`, restricted to the [desktop adapter](../../config/scripts/release/coordinated-deployment/hw-work-desktop-adapter.py). On the bench desktop, set `ORCA_HW_WORK_UPDATE_PROGRAM` to the absolute path of the trusted [SSH wrapper](../../config/scripts/release/coordinated-deployment/hw-work-desktop-ssh.sh). Coordination applies to interactive, stable desktop installs.
- A non-root Linux orcad process with a protected, root-owned Unix socket path and matching inherited listener. Configure `ORCA_HW_RUN_SOCKET_PATH`, `ORCA_HW_RUN_SOCKET_FD`, `ORCA_HW_RUN_PUBLIC_KEY`, `ORCA_HW_RUN_POLICY_DB`, `ORCA_HW_RUN_JOURNAL_DB`, `ORCA_HW_RUN_ISSUER`, and `ORCA_HW_RUN_SUBJECT`. Use test signing credentials and an administrator-controlled policy database. The separate TCP/WebSocket listener does not prove HW-run compatibility.

## Isolated checks

From the repository root on Linux with build prerequisites installed:

```bash
export ORCA_BACKGROUND_LAUNCH=1
suite=config/scripts/release/coordinated-deployment

timeout 900 pnpm build:orcad
timeout 900 pnpm test src/main/managed-server/ src/main/updater/ "$suite/" \
  src/main/runtime/orchestration/hw-run --maxWorkers=2
python3 -I "$suite/hw-work-slot-stage-test.py"
python3 -I "$suite/hw-work-desktop-adapter-test.py"
python3 -I "$suite/hw-work-orcad-socket-fixture.py" out/orcad
python3 -I "$suite/hw-work-socket-fixture.py"
```

On the disposable host, run the following fixture as root. It puts the socket under a temporary directory in `/run` and runs the test daemon as `nobody`:

```bash
python3 -I config/scripts/release/coordinated-deployment/hw-work-hw-run-fixture.py \
  --artifact out/orcad
```

The packaged fixture expects a challenge on the correct inherited descriptor, rejection of an invalid signature, and no challenge on the wrong descriptor even though HTTP responds. The adapter fixtures use a simulated driver; they do not prove a real cutover.

## Cutover and interruption rehearsal

1. Run `hw-work-package-stage.mjs prepare` with an owner-only staging directory outside `/opt/orca-ide`, the stable version, the trusted archive digest, and the absolute path to the verified `.deb`. Pass its returned `serverSha256` to `stage-slot` with the same directory, version, and archive digest. Verify the receipt and `.orca-ide-ok` marker. Staging extracts files; it does not run package hooks or activate a release.
2. With a representative workload running on the incumbent, exercise **Update**. When the driver cannot prove preservation or completion, verify that the incumbent is unchanged and the desktop installer is held.
3. With the bench ready for a safe cutover, exercise **Update** again. Verify the pinned package, incumbent and candidate process identities, ordinary RPC, and the HW-run protocol. The desktop installer must run only after candidate verification. Check the final versions and the workload outcome.
4. Interrupt the update after server cutover but before desktop installation. Confirm recovery uses the original deployment ID, version, and digest, and that it verifies the existing worker and restart evidence before allowing the pinned desktop installer.

## Stop conditions

If the artifact, worker identity, HW-run challenge, or workload evidence cannot be verified, stop. Do not substitute HTTP readiness or bypass the guard. If the outcome is unknown, preserve the journal, driver receipt or logs, and restart fence. Do not clear the marker or retry cutover as a new deployment. The original outcome must be recovered using `verify` or escalated to the fence owner.

Keep production updates disabled until successful cutover and interruption rehearsals pass with a real driver and a stable compatible package.
