# Coordinator quota failover

Failover is off by default. A local structured Claude or Codex coordinator can explicitly
nominate an existing standby chat for one Run it already owns:

```sh
orca orchestration run-use --id <run_id> --quota-standby orca_session_id:<standby_id>
orca orchestration run-use --id <run_id> --quota-standby off
```

This option configures the current binding; it does not take over a Run from another
coordinator. The standby's existing provider and account remain its own. Nomination is
memory-only and must be repeated after restarting Orca. Do not combine it with legacy takeover.

Only a fresh, settled, failed coordinator turn with a typed journal usage-limit cut can
transfer ownership. Idle status, account telemetry, generic 429s, authentication failures,
transport failures and other sessions' limits cannot trigger it. The Run owner, consumer
generation, runtime fences and exact chat identities must still match the nomination.

At transfer the standby must be loaded locally, idle, and own no Run or active Dispatch.
Unresolved sends, prompts, live provider child tasks, incomplete child-work evidence,
successor sessions, expired reset times and a usage-limited standby prevent transfer.
SSH, WSL, mobile configuration and terminal coordinators are outside this initial scope.

The existing Run moves to the standby with an incremented consumer generation. Its Tasks,
Dispatches, workers and pending mail remain in place. Old mailbox deliveries are fenced;
the displaced coordinator's quota continuation for that turn is durably cancelled.
Existing manual recovery and other sessions' automatic continuation remain available.

The standby receives a new recovery brief in that exact session, telling it to inspect the
Run and its inbox before continuing. The original prompt and conversation are not replayed.
This is not a conversation migration or worker replacement. Automatic return is disabled;
another handoff requires explicit nomination by the new owner.

Ownership transfer is not proof that the standby began a turn. If delivery is refused or
ambiguous, leave ownership at the standby, inspect its journal and the Run before manual
recovery, and do not resend blindly. Runtime warnings identify delivery failures. Disabling
the nomination before transfer cancels it; disabling afterward does not undo ownership.

## Reproduce without provider quotas

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm test src/main/runtime/orchestration/coordinator-quota-failover.test.ts --maxWorkers=2
```

The synthetic provider rig uses real session records, journals and orchestration database
operations. Before nomination, a quota turn leaves generation 1 at the original coordinator.
After a fresh nominated quota turn, generation 2 belongs to the exact standby, with one
unchanged Task and Dispatch, unread mail preserved, and a recovery brief in the standby
journal. Both Claude-to-Codex and Codex-to-Claude are exercised without contacting providers.
