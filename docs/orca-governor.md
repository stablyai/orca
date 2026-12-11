# orca-governor

[orca-governor](https://github.com/jhrlovexh-del/orca-governor) is an optional companion for multi-agent work. Orca already orchestrates agents. The companion decides which roles are worth invoking, which evidence can support a claim, whether an independent review passes, and whether one proposal may commit.

Version 0.1.0 is a Python 3.10+ library. The kernel uses the standard library only. It does not ship inside the Orca app, and this repository's runtime is unchanged.

The blueprint, skill contracts, and kernel live in the companion repository. This page is the boundary note for Orca reviewers.

## Why it exists

Orca answers host questions: which worktree, which agent, when to run, how messages travel, and where a result is stored. Those mechanisms stay here.

A multi-agent task still needs a smaller set of decisions that should not be folded into the scheduler:

- pick the minimum relevant role set under an explicit fan-out cap and cost budget
- label each source before anyone cites it
- return one assurance status that a single `PASS` cannot outvote
- publish at most one new state version for a proposal
- render a brief only from frozen, verified claims at that version

`orca-governor` is that decision layer. A host such as Orca supplies the task, the clock, persistence, and any live agents. The kernel returns decisions and the next state document.

## Boundary

| Orca | orca-governor |
| --- | --- |
| Orchestration, Runs, tasks, and worker supervision | Nothing. It does not start agents. |
| Git worktrees and workspace layout | Nothing. It does not touch a checkout. |
| Scheduling, cron, locks, and multi-writer storage | Nothing. Callers pass `as_of` and `committed_at`. |
| Messaging and channel delivery | Nothing. A frozen brief is data. The host delivers it. |
| Process execution | Nothing. A selected role is a request, not a spawned process. |
| — | Budgeted minimum-set routing |
| — | Evidence thresholds (`VERIFIED`, `UNVERIFIED`, `STALE`, `REJECTED`) |
| — | Independent assurance (`PASS`, `WARNING`, `BLOCK`) |
| — | Single-commit proposal gating |
| — | Frozen-artifact brief synthesis |

The kernel does not read the clock, take a lock, send a message, fetch a URL, or import Orca. Orca does not import the kernel. Integration is a host calling one library, or an agent loading the companion skills beside Orca's own skills.

## Pipeline

```text
budgeted-router -> evidence-gate -> assurance-arbiter -> proposal_gate -> brief-synth
```

1. **budgeted-router** selects the smallest relevant role set. Every skipped role has a reason. A request to contact every role is refused. `selection_mode` stays `minimum_set`.
2. **evidence-gate** labels each source. An abstract is not a full text. A score is recorded for the audit and cannot override a hard gate.
3. **assurance-arbiter** returns `PASS`, `WARNING`, or `BLOCK`. One role's `PASS` does not cancel another role's `BLOCK`. An acknowledgement cannot publish a `BLOCK`.
4. **proposal_gate** is the only publisher. It commits when `base_state_version` matches, the payload is new, and assurance allows it. The version increases by one and an immutable receipt is stored. A replay of the same proposal returns the original receipt.
5. **brief-synth** renders a brief from frozen artifacts of that same version, using verified claims only, under a length cap. Over-cap text is refused whole. A refused commit leaves the brief `NOT_RUN`.

`WARNING` can update facts when the caller acknowledges it and the commit policy allows a warning commit. Brief synthesis still waits for `PASS` and `VERIFIED` claims.

## Skills and kernel

Agent contracts are `skills/*/SKILL.md` in the companion repo. Executable rules are the matching Python modules. The skills do not import the package.

| Skill | Module | Result |
| --- | --- | --- |
| [`budgeted-router`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/budgeted-router/SKILL.md) | `router` | Selected roles, skipped roles, and skip reasons |
| [`evidence-gate`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/evidence-gate/SKILL.md) | `triage` | `VERIFIED` / `UNVERIFIED` / `STALE` / `REJECTED`, plus an audit snapshot |
| [`assurance-arbiter`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/assurance-arbiter/SKILL.md) | `arbiter` | `PASS` / `WARNING` / `BLOCK`, and the merged writes a gate may publish |
| — | `proposal_gate` | A new state version and a receipt, or a refusal. There is no fifth skill. The arbiter skill states the commit rules; this module is the publisher. |
| [`brief-synth`](https://github.com/jhrlovexh-del/orca-governor/blob/main/skills/brief-synth/SKILL.md) | `brief` | A length-capped brief, or a refusal |

Shared records live in `models`. `pipeline` runs one JSON case through the stages. The CLI commands are `route`, `triage`, `gate`, `pipeline`, and `demo`.

Routing defaults are `max_fan_out` 3 and `max_cost` 3. Profiles are `fast_path` (no roles), `single`, `cross_domain` (two roles), and `complex` (three or more). Evidence defaults reject `secondary` and `unknown` as verified sources (`minimum_source_quality` 11). Freshness windows default to volatile 7, policy 30, reviewed 180, and evergreen 365 days. Callers can replace those defaults per call.

A governed document has `schema_version` 1, an integer `state_version`, a `facts` object, and a list of receipts. `schema_version` 1 is the only readable schema.

Full stage rules: [docs/architecture.md](https://github.com/jhrlovexh-del/orca-governor/blob/main/docs/architecture.md).

## Adopt it beside Orca

Keep using Orca for worktrees, scheduling, messaging, and execution. Add the companion only where a task needs the decisions above.

### Skills

Install the four contracts the same way as other agent skills, from the companion repository:

```bash
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill budgeted-router
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill evidence-gate
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill assurance-arbiter
npx skills add https://github.com/jhrlovexh-del/orca-governor --skill brief-synth
```

Add `--global` or `--agent` the same way as for [Orca's own skills](https://orca.dev/docs/cli/skills). These names are not bundled with Orca, and `orca skills update` does not refresh them. Load each `SKILL.md` before an agent routes, triages, arbitrates, or writes a brief. Orca skills such as `orchestration` and `orca-cli` stay the authority for Runs, worktrees, and terminals.

### Kernel

From a checkout of `https://github.com/jhrlovexh-del/orca-governor`:

```bash
python -m unittest discover -s tests -p "test_*.py" -v
python examples/run_demo.py
```

The tests and the demo add `src` to `sys.path`. The module entry point needs `PYTHONPATH=src`, or `pip install -e .` when setuptools is available. After that, `orca-governor` is also a console script.

```bash
python -m orca_governor route examples/fixtures/passed_case.json
python -m orca_governor triage examples/fixtures/blocked_case.json
python -m orca_governor gate examples/fixtures/passed_case.json
python -m orca_governor pipeline examples/fixtures/blocked_case.json
python -m orca_governor demo
```

Public functions are `route`, `triage`, `arbitrate`, `commit`, `seal_verified`, and `synthesize`. A host persists the returned document, starts only the selected roles, and delivers a frozen brief when it chooses to. The kernel never does those steps itself.

The demo prints a blocked case and a passed case. The blocked case keeps its state version. The passed case commits the next version and prints a frozen brief whose only claim is the verified sentence in that fixture.

## What changed in this repository

Documentation only:

- this page, for the boundary and the adoption path
- a short pointer in the root `README.md`

No TypeScript, Electron, native runtime, `package.json`, lockfile, or test changes. The kernel and the four skill contracts are not copied here, so they cannot drift from [orca-governor](https://github.com/jhrlovexh-del/orca-governor).
